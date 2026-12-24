"""真实交互测试：打字 -> 发送 -> 逐字上屏 -> 记录写入

需要静态服务器指向项目根目录。默认假设 127.0.0.1:8000；
test/docs.test.js 会自己起一个并通过 DESKPET_URL 传进来。
"""
import os
import time
import tempfile
import atexit
from playwright.sync_api import sync_playwright

_temp_screenshots = []
def _cleanup_screenshots():
    for f in _temp_screenshots:
        try:
            if os.path.exists(f):
                os.remove(f)
        except Exception:
            pass
atexit.register(_cleanup_screenshots)

def _get_screenshot_path(filename):
    art_dir = os.environ.get("DESKPET_TEST_ARTIFACTS")
    if art_dir:
        os.makedirs(art_dir, exist_ok=True)
        return os.path.join(art_dir, filename)
    p = os.path.join(tempfile.gettempdir(), filename)
    _temp_screenshots.append(p)
    return p

URL = os.environ.get("DESKPET_URL", "http://127.0.0.1:8000") + "/index.html"
# 可用 DESKPET_CHROME 指定浏览器路径；不设则先试 /usr/bin/chromium，
# 再回落到 Playwright 自带的 chromium（Windows/Mac 机器通常走这条）。
_env = os.environ.get("DESKPET_CHROME")
_candidates = [_env] if _env else [
    "/usr/bin/chromium",
    r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Microsoft\Edge\Application\msedge.exe",
    r"C:\Program Files\Google\Chrome\Application\chrome.exe",
    r"C:\Program Files (x86)\Google\Chrome\Application\chrome.exe",
    None
]
CHROME = next((c for c in _candidates
               if c is not None and os.path.exists(c)), None)

fails = []
def check(name, cond, extra=""):
    print(("PASS  " if cond else "FAIL  ") + name + (("  " + extra) if extra else ""))
    if not cond: fails.append(name)

def wait_until(page, expr, timeout_ms=5000, interval_ms=50):
    """CSP-safe polling helper: avoids Page.wait_for_function (which triggers EvalError under script-src 'self' in Playwright 1.49)."""
    deadline = time.monotonic() + (timeout_ms / 1000.0)
    while True:
        if page.evaluate(expr):
            return
        if time.monotonic() >= deadline:
            raise TimeoutError(f"wait_until timed out after {timeout_ms}ms: {expr[:120]}")
        page.wait_for_timeout(interval_ms)

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=CHROME, args=["--no-sandbox"])
    pg = b.new_page(viewport={"width": 340, "height": 480})
    errs = []
    pg.on("pageerror", lambda e: errs.append(str(e)))
    pg.goto(URL)
    pg.wait_for_timeout(600)

    check("页面加载无 JS 报错", not errs, "; ".join(errs[:2]))

    # 启动那一帧：data-state 必须已经是 idle 且没有切换微动。
    # setState 用 body 的 data-state 当"上一次是什么"的唯一出处，
    # 若启动时它是空值，第一次 setState('idle')（hideBubble 收尾必经）
    # 就会被当成一次切换 —— 她一上屏莫名其妙压扁一下。
    check("启动时 data-state 已是 idle 且没有残留切换微动",
          pg.evaluate("document.body.dataset.state") == "idle"
          and not pg.evaluate("pet.classList.contains('state-switch')"),
          repr(pg.evaluate("document.body.dataset.state")))

    # ---- v1.0 方案二：独立对话窗（chat.html）专用 mock（笔 4）----
    CHAT_MOCK = """
    window.__chat = [
      {role:'user', content:'在吗', messageId:'m-1', windowNo:1, bridge:true, synthetic:false, t:1790000000000},
      {role:'assistant', content:'在的[state:happy]', messageId:'m-2', windowNo:2, bridge:false, synthetic:false, t:1790000001000},
      {role:'user', content:'[自主感知触发]：用户戳了你 5 下', messageId:'m-3', windowNo:2, bridge:false, synthetic:true, t:null}
    ];
    window.__calls = [];
    window.deskpet = {
      onDelta(cb){ window.__deltaCb = cb; },
      onWardrobe(){}, wardrobeState(){ return Promise.resolve(null); },
      async chatHistory(){ window.__calls.push(['chatHistory']); return window.__chat.slice(); },
      async chatBusy(busy, state){ window.__calls.push(['chatBusy', !!busy, state || null]); return {ok:true}; },
      async chatWindowClose(){ window.__calls.push(['chatWindowClose']); return {ok:true}; },
      async chatWindowHome(){ window.__calls.push(['chatWindowHome']); return {ok:true}; },
      async send(t){
        window.__calls.push(['send', t]);
        if (t === 'boom') return { ok:false, error:'测试故障' };
        if (window.__deltaCb) { window.__deltaCb('逐字'); window.__deltaCb('回复'); }
        window.__chat = window.__chat.concat([
          {role:'user', content:t, messageId:'m-u' + window.__chat.length, windowNo:2, bridge:false, synthetic:false, t:1790000002000},
          {role:'assistant', content:'逐字回复', messageId:'m-a' + window.__chat.length, windowNo:2, bridge:false, synthetic:false, t:1790000003000}
        ]);
        return { ok:true, text:'逐字回复', state:'happy' };
      }
    };
    """
    pg3 = b.new_page(viewport={"width": 380, "height": 520})
    errs3 = []
    pg3.on("pageerror", lambda e: errs3.append(str(e)))
    pg3.add_init_script(CHAT_MOCK)
    pg3.goto(URL.replace('index.html', 'chat.html'))
    pg3.wait_for_timeout(400)

    # v1.0 方案二：主窗输入条已退役，对话迁独立窗
    check("主窗输入条已退役（对话迁独立窗）", pg.query_selector("#inputBar") is None)

    # 右键 -> 对话（预览无 api：只进 talking 态；Electron 下开独立对话窗）
    pg.click("#pet", button="right")
    pg.wait_for_timeout(250)
    check("右键弹出菜单", pg.is_visible("#menu"))
    pg.click('#menu div[data-act="talk"]')
    pg.wait_for_timeout(300)
    check("点菜单进入对话态（talking）", pg.evaluate("document.body.classList.contains('talking')"))

    # 打字并发送（v1.0 方案二：对话在独立对话窗 chat.html 进行）
    pg3.fill("#input", "你好呀，记住我叫阿哲")
    pg3.keyboard.press("Enter")
    pg3.wait_for_timeout(500)
    check("发送后对话窗即时上屏（用户气泡含留言）",
          pg3.evaluate("[...document.querySelectorAll('#chatList .b-user')].some(r => r.textContent.includes('阿哲'))"))
    check("流式结束后文本完整（对账显示助手回复）",
          pg3.evaluate("[...document.querySelectorAll('#chatList .b-text')].some(e => e.textContent.includes('逐字回复'))"))
    check("权威对账后历史如实（行数 = 单一事实源条数）",
          pg3.evaluate("document.querySelectorAll('#chatList .b-row').length") == pg3.evaluate("window.__chat.length"))
    check("收尾无流式临时残留",
          pg3.evaluate("document.querySelectorAll('#chatList .b-streaming').length") == 0)
    check("发送后输入框清空", (pg3.input_value("#input") or "") == "")
    check("synthetic 条目渲染为 note（绝不冒充用户）",
          pg3.evaluate("document.querySelectorAll('#chatList .b-note').length") >= 1)


    # v1.0 记录面板退役：对话窗即记录（4 项墓碑契约）
    check("记录面板已退役（DOM 无 #log）", pg.query_selector("#log") is None)
    check("菜单已无「记录」项", pg.query_selector('#menu div[data-act="log"]') is None)
    check("日志函数族已退役（addLog/toggleLog 不存在）",
          pg.evaluate("typeof addLog") == "undefined" and pg.evaluate("typeof toggleLog") == "undefined")
    check("她的嘴保留（#bubble 仍在）", pg.query_selector("#bubble") is not None)

    # 设置面板
    pg.click("#pet", button="right")
    pg.wait_for_timeout(250)
    pg.click('#menu div[data-act="panel"]')
    pg.wait_for_timeout(400)
    check("设置面板可打开", pg.is_visible("#panel"))
    # 预览模式没有 api，refreshStats 会提前返回，此处只验证元素存在；
    # Key 状态文案在 Electron 下由 refreshStats 填充
    check("Key 状态提示元素存在", "Key" in (pg.text_content("#keyState") or ""))
    check("Key 输入框存在", pg.is_visible("#keyInput"))

    # 记忆管理区（预览模式应显示占位文案，而不是报错）
    pg.click('.pnav-item[data-sec="memory"]')
    pg.wait_for_timeout(120)
    check("记忆列表区块存在", pg.is_visible("#memList"))
    check("预览模式记忆区有降级文案",
          "预览" in (pg.text_content("#memList") or ""))

    # 衣柜区（预览模式同样必须降级，而不是空面板或报错）
    pg.keyboard.press("Escape")   # v1.0：衣橱自设置独立，关设置后走菜单
    pg.wait_for_timeout(200)
    pg.click("#pet", button="right")
    pg.wait_for_timeout(250)
    pg.click('#menu div[data-act="wardrobe"]')
    pg.wait_for_timeout(300)
    check("衣柜预设区存在", pg.query_selector("#wdPresets") is not None)
    check("预览模式衣柜区有降级文案",
          "预览" in (pg.text_content("#wdSlots") or ""))
    check("衣柜提示写明不影响性格",
          "不影响性格" in (pg.text_content("#wdHint") or ""))
    pg.keyboard.press("Escape")   # 关衣橱（测试隔离：不让它盖住立绘影响后续用例）
    pg.wait_for_timeout(200)

    # 换装图层：预览模式没有 api，必须回退单张 pet.png，不能是空白
    layered = pg.evaluate("document.querySelector('#figure').classList.contains('layered')")
    sprite_vis = pg.is_visible("#sprite")
    check("无衣柜数据时回退单图皮套（桌宠不会变空白）",
          (not layered) and sprite_vis, "layered=%s visible=%s" % (layered, sprite_vis))
    check("回退时图层容器为空",
          pg.evaluate("document.querySelector('#layers').children.length") == 0)

    # ---------------------------------------------------------------
    # 带 mock bridge 的页面：验证真实换装路径（图层上屏 + 面板交互）
    # ---------------------------------------------------------------
    MOCK = """
    window.__wd = { equip: {hair:'silver_wavy_01',hairAccessory:'black_bow_01',
        top:'lace_corset_01',bottom:'black_shorts_01',dress:null,
        socks:'white_thighhigh_01',shoes:'black_boots_01',
        outerwear:'white_tech_jacket_01',accessory:null},
      preset:'default' };
    window.__calls = [];
    // 与 src/wardrobe.js 同款：v1.0 发型放开为自由可脱槽位（身份由发色承载，不由槽位承载），
    // 槽位上若标 required 则不许脱空（保留机制，当前 0 个槽位 required）。
    const SLOTS = [
      {id:'hair',z:48,backZ:1,name:'发型'},{id:'socks',z:20,name:'袜子'},
      {id:'dress',z:30,name:'连衣裙'},{id:'top',z:31,name:'上装'},
      {id:'bottom',z:32,name:'下装'},{id:'outerwear',z:40,name:'外套'},
      {id:'shoes',z:45,name:'鞋子'},{id:'hairAccessory',z:50,name:'发饰'},
      {id:'accessory',z:60,name:'饰品'}];
    const ITEMS = {
      hair:[{id:'silver_wavy_01',name:'银白微卷长发'}],
      hairAccessory:[{id:'black_bow_01',name:'右侧黑色蝴蝶结'}],
      top:[{id:'lace_corset_01',name:'黑色蕾丝吊带'},{id:'gray_tee_01',name:'灰色宽松T恤'},{id:'cream_cotton_tee_01',name:'奶白软棉内搭'},{id:'warm_ivory_top_01',name:'暖米白短袖T恤'}],
      bottom:[{id:'black_shorts_01',name:'黑色短裤'},{id:'sport_shorts_01',name:'深灰运动短裤'},{id:'soft_lounge_shorts_01',name:'浅雾灰宽松软短裤'},{id:'dawn_light_shorts_01',name:'浅灰蓝轻快短裤'}],
      dress:[{id:'gothic_black_01',name:'哥特黑连衣裙'},{id:'moonwhite_shirt_dress_01',name:'月白宽大长衬衫裙'},{id:'cream_knit_dress_01',name:'米白软针织长裙'}],
      socks:[{id:'white_thighhigh_01',name:'白色过膝袜'},{id:'slouch_socks_01',name:'奶白中筒堆堆袜'},{id:'light_ankle_socks_01',name:'浅米白短袜'},{id:'warm_thick_socks_01',name:'暖米白厚针织袜'}],
      shoes:[{id:'black_boots_01',name:'黑色厚底靴'},{id:'white_sneakers_01',name:'白色运动鞋'},{id:'moonwhite_slippers_01',name:'月白软拖鞋'},{id:'ivory_sneakers_01',name:'暖米白轻便运动鞋'},{id:'oatmeal_plush_slippers_01',name:'燕麦毛绒软拖鞋'}],
      outerwear:[{id:'white_tech_jacket_01',name:'落肩白色外套'},{id:'mistblue_cardigan_01',name:'雾蓝软针织长开衫'},{id:'dawn_sky_jacket_01',name:'浅晴空蓝短外套'},{id:'oatmeal_hood_cloak_01',name:'燕麦浅咖软绒兜帽斗篷'}],
      accessory:[{id:'choker_key_01',name:'黑色项圈（钥匙坠）'},{id:'soft_gray_scarf_01',name:'浅奶灰素色软围巾'}]};
    const FILE = {};
    Object.entries(ITEMS).forEach(([s,arr]) => arr.forEach(i => {
      const dir = {hair:'hair',hairAccessory:'hair-accessories',top:'tops',bottom:'bottoms',
                   dress:'dresses',socks:'socks',shoes:'shoes',outerwear:'outerwear',
                   accessory:'accessories'}[s];
      FILE[i.id]=dir+'/'+i.id+'.png';
    }));
    function layers(){
      return SLOTS.filter(s=>window.__wd.equip[s.id])
        .map(s=>{
          const id=window.__wd.equip[s.id];
          const layer={slot:s.id,z:s.z,itemId:id,src:'assets/character/'+(id==='silver_wavy_01'?'hair/silver_wavy_01_front.png':FILE[id])};
          if(id==='silver_wavy_01'){layer.backSrc='assets/character/hair/silver_wavy_01_back.png';layer.backZ=s.backZ;}
          return layer;
        })
        .sort((a,b)=>a.z-b.z);
    }
    // 与数据层同款规则：连衣裙不与上装/下装共存，身份件不许脱空
    function validate(e){
      if(e.dress&&(e.top||e.bottom)) return '连衣裙不能和上装/下装同时穿';
      for(const s of SLOTS) if(s.required&&!e[s.id]) return s.name+' 是身份，不能脱空';
      return null;
    }
    window.deskpet = {
      onDelta(){}, onWardrobe(cb){ window.__wdCb = cb; }, onChatBusy(cb){ window.__chatBusyCb = cb; },
      onMotionState(cb){ window.__motionCb = cb; },
      setIgnoreMouseEvents(ignore){ window.__ignoreEvents = ignore; },
      async getConfig(){ return {hasKey:true, keyEncrypted:true}; },
      // model 来自配置文件，是唯一可能带用户可控内容的统计字段：
      // 故意塞一段注入串，验证它只作为文本出现
      async report(){ return {requests:5, model:'<img src=x onerror=alert(1)>',
        rate:99, peak:false, lastRate:100, hit:10, miss:2, out:3, cost:0.1,
        windowNo:1, windowTurns:2, windowTarget:100, historyTokens:100,
        contextTokens:300, segments:1, memoryTokens:20, memoryCap:1500,
        compressions:1, merges:0}; },
      async listMemory(){ return []; },
      async deleteMemory(){ return true; },
      async clearMemory(){ return true; },
      dragStart(){}, dragEnd(){}, dragMove(){}, quit(){}, togglePin(){}, resize(){},
      openConfig(){}, setKey(){},
      activity(t){ window.__calls.push(['activity', t]); },
      async proactiveCheck(){
        window.__calls.push(['proactiveCheck']);
        return (typeof window.__offer === 'function') ? window.__offer() : (window.__offer || null);
      },
      async wardrobeState(){
        return { catalog:{ slots:SLOTS, items:ITEMS,
                  presets:{default:'默认白毛套装',casual:'日常休闲',gothic:'哥特风',lazy_moonwhite:'懒 · 月白衬衫',quiet_mistblue:'静 · 雾蓝开衫',bright_dawnsky:'亮 · 晴空轻快',wrap_oatmeal:'裹 · 燕麦斗篷'},
                  wipPresets:[],
                  equip:window.__wd.equip, preset:window.__wd.preset },
                 layers: layers() };
      },
      async wardrobeSet(slot,itemId){
        window.__calls.push(['set',slot,itemId]);
        const next = {...window.__wd.equip,[slot]:itemId};
        const bad = validate(next);
        if(bad) return {ok:false,error:bad};
        if(window.__wd.equip[slot]===itemId) return {ok:true,changed:false};
        window.__wd.equip = next; window.__wd.preset=null;
        if(window.__wdCb) window.__wdCb(layers());
        return {ok:true,changed:true};
      },
      async wardrobePreset(id){
        window.__calls.push(['preset',id]);
        if(!{default:1,casual:1,gothic:1,lazy_moonwhite:1,quiet_mistblue:1,bright_dawnsky:1,wrap_oatmeal:1}[id]) return {ok:false,error:'没有这个套装'};
        const P = {
          default:{hair:'silver_wavy_01',hairAccessory:'black_bow_01',top:'lace_corset_01',
                   bottom:'black_shorts_01',dress:null,socks:'white_thighhigh_01',
                   shoes:'black_boots_01',outerwear:'white_tech_jacket_01',accessory:null},
          casual:{top:'gray_tee_01',bottom:'sport_shorts_01',dress:null,
                  shoes:'white_sneakers_01',outerwear:null},
          gothic:{dress:'gothic_black_01',top:null,bottom:null,
                  shoes:'black_boots_01',outerwear:null},
          lazy_moonwhite:{hair:'silver_wavy_01',hairAccessory:null,dress:'moonwhite_shirt_dress_01',
                  top:null,bottom:null,socks:null,shoes:'moonwhite_slippers_01',outerwear:null},
          quiet_mistblue:{hair:'silver_wavy_01',hairAccessory:null,outerwear:'mistblue_cardigan_01',
                  top:'cream_cotton_tee_01',bottom:'soft_lounge_shorts_01',dress:null,
                  socks:'slouch_socks_01',shoes:null},
          bright_dawnsky:{hair:'silver_wavy_01',hairAccessory:null,outerwear:'dawn_sky_jacket_01',
                  top:'warm_ivory_top_01',bottom:'dawn_light_shorts_01',dress:null,
                  socks:'light_ankle_socks_01',shoes:'ivory_sneakers_01'},
          wrap_oatmeal:{hair:'silver_wavy_01',hairAccessory:null,dress:'cream_knit_dress_01',
                  top:null,bottom:null,outerwear:'oatmeal_hood_cloak_01',
                  socks:'warm_thick_socks_01',shoes:'oatmeal_plush_slippers_01'}}[id];
        const next = {...window.__wd.equip,...P};
        const bad = validate(next);
        if(bad) return {ok:false,error:bad};
        window.__wd.equip = next; window.__wd.preset = id;
        if(window.__wdCb) window.__wdCb(layers());
        return {ok:true,changed:true};
      },
      async send(t, o){
        window.__calls.push(['send', t, o ? JSON.stringify(o) : null]);
        if (o && o.proactive) {
          // 主进程拒收过期提案时只回 declined：这轮该当没发生过
          if (window.__decline) return { ok:false, declined:true, proactive:true };
          return { ok:true, text:'谁一直戳我呀~', state:'annoyed',
                   wears:[], proactive:true };
        }
        // 模拟一次真实换装：模型提案 -> 程序执行 -> 结果如实带回
        // wears 是数组（main.js 契约）：一条回复连发多个提案时逐条列出
        const r = await window.deskpet.wardrobePreset('gothic');
        return { ok:true, text:'我换上哥特那套了~', state:'happy',
                 wears:['gothic'],
                 wearNote: r.ok?'已实际换上 gothic':'gothic 未生效：'+r.error };
      }
    };
    """
    pg2 = b.new_page(viewport={"width": 340, "height": 480})
    errs2 = []
    pg2.on("pageerror", lambda e: errs2.append(str(e)))
    pg2.add_init_script(MOCK)
    pg2.goto(URL)
    pg2.wait_for_timeout(1200)
    check("mock 桥接下页面无 JS 报错", not errs2, "; ".join(errs2[:2]))
    check("图层上屏后进入 layered 模式",
          pg2.evaluate("document.querySelector('#figure').classList.contains('layered')"))
    check("默认套装渲染出 base(z=5) + 双层头发 + 其余 6 层（共 9 个 img）",
          pg2.evaluate("document.querySelector('#layers').children.length") == 9,
          "n=%s" % pg2.evaluate("document.querySelector('#layers').children.length"))
    check("layered 时单图皮套隐藏（不出现重影）",
          not pg2.is_visible("#sprite"))
    z = pg2.evaluate("""[...document.querySelectorAll('#layers .layer:not(.base)')]
        .map(e => Number(e.style.zIndex))""")
    base_z = pg2.evaluate("Number(document.querySelector('#layers .layer.base').style.zIndex)")
    check("图层全正数 z 顺序：hair_back(1) < base(5) < 衣物 < hair_front(48) < 发饰(50)",
          base_z == 5 and len(z) == 8 and min(z) == 1 and 48 in z and 50 in z and sorted(z) == z,
          "base=%s z=%s" % (base_z, z))
    check("每张图层都占满画布（同锚点对齐）",
          pg2.evaluate("""(() => {const a=[...document.querySelectorAll('#layers img')];
            const w=a[0].clientWidth;
            return a.every(e => Math.abs(e.clientWidth-w)<1);})()"""))

    pg2.screenshot(path=_get_screenshot_path("pw_wardrobe_default.png"))

    # 面板：预设按钮 + 槽位按钮 + 身份件不给「脱下」
    pg2.click("#pet", button="right")
    pg2.wait_for_timeout(250)
    pg2.click('#menu div[data-act="wardrobe"]')   # v1.0：衣橱独立入菜单
    pg2.wait_for_timeout(500)
    check("衣柜渲染出 7 个预设按钮",
          pg2.evaluate("document.querySelectorAll('#wdPresets button').length") == 7)
    check("当前预设高亮",
          pg2.evaluate("document.querySelector('#wdPresets button.on').textContent")
          == "默认白毛套装")
    check("每个有货槽位一行",
          pg2.evaluate("document.querySelectorAll('#wdSlots .wd-row').length") == 9)
    check("发型槽提供脱下按钮",
          pg2.evaluate("""[...document.querySelectorAll('#wdSlots .wd-row')]
            .filter(r => r.querySelector('.wd-slot').textContent === '发型')
            .every(r => r.querySelector('.wd-off') !== null)"""))
    check("普通槽给脱下按钮",
          pg2.evaluate("""[...document.querySelectorAll('#wdSlots .wd-row')]
            .filter(r => r.querySelector('.wd-slot').textContent === '外套')
            .every(r => r.querySelector('.wd-off') !== null)"""))
    check("面板文案不泄漏 itemId 之外的内部字段",
          pg2.evaluate("document.querySelector('#wdSlots').innerHTML.includes('<script')")
          is False)

    # P1-② 解锁验证：casual / gothic 无 (待制作) 拦截，点击直出 160x200 图层
    check("衣柜 presets 均已解锁（无 wd-wip 与待制作后缀）",
          pg2.evaluate("""(() => {
            const btns = [...document.querySelectorAll('#wdPresets button')];
            return btns.length === 7
              && !document.querySelector('#wdPresets button.wd-wip')
              && btns.every(b => !b.textContent.includes('待制作') && !b.textContent.includes('In Progress'));
          })()"""))

    pg2.evaluate("[...document.querySelectorAll('#wdPresets button')].find(b => b.textContent.trim() === '日常休闲').click()")
    wait_until(pg2, """() => {
      const imgs = [...document.querySelectorAll('#layers img')];
      return window.__wd.preset === 'casual'
        && imgs.some(i => i.src.includes('gray_tee_01.png'))
        && imgs.every(i => i.complete && i.naturalWidth > 0);
    }""")
    casual_info = pg2.evaluate("""(() => {
      const imgs = [...document.querySelectorAll('#layers img')];
      const srcs = imgs.map(i => i.getAttribute('src') || '');
      return {
        preset: window.__wd.preset,
        hasTee: srcs.some(s => s.endsWith('tops/gray_tee_01.png')),
        hasShorts: srcs.some(s => s.endsWith('bottoms/sport_shorts_01.png')),
        hasShoes: srcs.some(s => s.endsWith('shoes/white_sneakers_01.png')),
        all160x200: imgs.every(i => i.naturalWidth === 160 && i.naturalHeight === 200),
      };
    })()""")
    check("点击日常休闲预设切换到 casual 并加载 160x200 新资产",
          casual_info["preset"] == "casual" and casual_info["hasTee"]
          and casual_info["hasShorts"] and casual_info["hasShoes"] and casual_info["all160x200"],
          repr(casual_info))

    pg2.evaluate("[...document.querySelectorAll('#wdPresets button')].find(b => b.textContent.trim() === '哥特风').click()")
    wait_until(pg2, """() => {
      const imgs = [...document.querySelectorAll('#layers img')];
      return window.__wd.preset === 'gothic'
        && imgs.some(i => i.src.includes('gothic_black_01.png'))
        && imgs.every(i => i.complete && i.naturalWidth > 0);
    }""")
    gothic_info = pg2.evaluate("""(() => {
      const imgs = [...document.querySelectorAll('#layers img')];
      const srcs = imgs.map(i => i.getAttribute('src') || '');
      return {
        preset: window.__wd.preset,
        top: window.__wd.equip.top,
        bottom: window.__wd.equip.bottom,
        hasDress: srcs.some(s => s.endsWith('dresses/gothic_black_01.png')),
        all160x200: imgs.every(i => i.naturalWidth === 160 && i.naturalHeight === 200),
      };
    })()""")
    check("点击哥特风预设切换到 gothic、清空上下装并加载 160x200 新资产",
          gothic_info["preset"] == "gothic" and gothic_info["top"] is None
          and gothic_info["bottom"] is None and gothic_info["hasDress"] and gothic_info["all160x200"],
          repr(gothic_info))

    # Batch 1：百搭饰品轻量开关（浅奶灰围巾）+ 懒·月白衬衫切套保留围巾
    check("衣橱百搭饰品区渲染浅奶灰围巾开关",
          pg2.evaluate("!!document.querySelector('#wdAccessories button[data-item-id=\"soft_gray_scarf_01\"]')"))
    pg2.evaluate("document.querySelector('#wdAccessories button[data-item-id=\"soft_gray_scarf_01\"]').click()")
    wait_until(pg2, """() => window.__wd.equip.accessory === 'soft_gray_scarf_01'
      && [...document.querySelectorAll('#layers img')].some(i => i.src.includes('soft_gray_scarf_01.png') && i.complete && i.naturalWidth === 160)""")
    pg2.evaluate("[...document.querySelectorAll('#wdPresets button')].find(b => b.textContent.includes('月白衬衫')).click()")
    wait_until(pg2, """() => {
      const imgs = [...document.querySelectorAll('#layers img')];
      return window.__wd.preset === 'lazy_moonwhite'
        && imgs.some(i => i.src.includes('moonwhite_shirt_dress_01.png'))
        && imgs.some(i => i.src.includes('moonwhite_slippers_01.png'))
        && imgs.every(i => i.complete && i.naturalWidth > 0);
    }""")
    lazy_info = pg2.evaluate("""(() => {
      const imgs = [...document.querySelectorAll('#layers img')];
      const srcs = imgs.map(i => i.getAttribute('src') || '');
      return {
        preset: window.__wd.preset,
        acc: window.__wd.equip.accessory,
        bow: window.__wd.equip.hairAccessory,
        hasDress: srcs.some(s => s.endsWith('dresses/moonwhite_shirt_dress_01.png')),
        hasSlip: srcs.some(s => s.endsWith('shoes/moonwhite_slippers_01.png')),
        hasScarf: srcs.some(s => s.endsWith('accessories/soft_gray_scarf_01.png')),
        all160x200: imgs.every(i => i.naturalWidth === 160 && i.naturalHeight === 200),
      };
    })()""")
    check("Batch 1 切到 lazy_moonwhite 加载 160x200 月白衬衫与软拖、摘黑蝴蝶结且保留已戴围巾",
          lazy_info["preset"] == "lazy_moonwhite" and lazy_info["acc"] == "soft_gray_scarf_01"
          and lazy_info["bow"] is None and lazy_info["hasDress"] and lazy_info["hasSlip"]
          and lazy_info["hasScarf"] and lazy_info["all160x200"],
          repr(lazy_info))

    # Batch 2：切到 quiet_mistblue（静 · 雾蓝开衫）加载 4 件 160×200、shoes===null 且保留已戴围巾
    pg2.evaluate("[...document.querySelectorAll('#wdPresets button')].find(b => b.textContent.includes('雾蓝开衫')).click()")
    wait_until(pg2, """() => {
      const imgs = [...document.querySelectorAll('#layers img')];
      return window.__wd.preset === 'quiet_mistblue'
        && imgs.some(i => i.src.includes('mistblue_cardigan_01.png'))
        && imgs.some(i => i.src.includes('cream_cotton_tee_01.png'))
        && imgs.some(i => i.src.includes('soft_lounge_shorts_01.png'))
        && imgs.some(i => i.src.includes('slouch_socks_01.png'))
        && imgs.every(i => i.complete && i.naturalWidth > 0);
    }""")
    quiet_info = pg2.evaluate("""(() => {
      const imgs = [...document.querySelectorAll('#layers img')];
      const srcs = imgs.map(i => i.getAttribute('src') || '');
      return {
        preset: window.__wd.preset,
        acc: window.__wd.equip.accessory,
        shoes: window.__wd.equip.shoes,
        dress: window.__wd.equip.dress,
        bow: window.__wd.equip.hairAccessory,
        hasCard: srcs.some(s => s.endsWith('outerwear/mistblue_cardigan_01.png')),
        hasTee: srcs.some(s => s.endsWith('tops/cream_cotton_tee_01.png')),
        hasShorts: srcs.some(s => s.endsWith('bottoms/soft_lounge_shorts_01.png')),
        hasSocks: srcs.some(s => s.endsWith('socks/slouch_socks_01.png')),
        hasScarf: srcs.some(s => s.endsWith('accessories/soft_gray_scarf_01.png')),
        all160x200: imgs.every(i => i.naturalWidth === 160 && i.naturalHeight === 200),
      };
    })()""")
    check("Batch 2 切到 quiet_mistblue 加载 4 件 160x200（shoes=null 堆堆袜）且保留已戴围巾",
          quiet_info["preset"] == "quiet_mistblue" and quiet_info["acc"] == "soft_gray_scarf_01"
          and quiet_info["shoes"] is None and quiet_info["dress"] is None and quiet_info["bow"] is None
          and quiet_info["hasCard"] and quiet_info["hasTee"] and quiet_info["hasShorts"]
          and quiet_info["hasSocks"] and quiet_info["hasScarf"] and quiet_info["all160x200"],
          repr(quiet_info))

    # Batch 3：切到 bright_dawnsky（亮 · 晴空轻快）加载 5 件 160×200 且保留已戴围巾
    pg2.evaluate("[...document.querySelectorAll('#wdPresets button')].find(b => b.textContent.includes('晴空轻快')).click()")
    wait_until(pg2, """() => {
      const imgs = [...document.querySelectorAll('#layers img')];
      return window.__wd.preset === 'bright_dawnsky'
        && imgs.some(i => i.src.includes('dawn_sky_jacket_01.png'))
        && imgs.some(i => i.src.includes('warm_ivory_top_01.png'))
        && imgs.some(i => i.src.includes('dawn_light_shorts_01.png'))
        && imgs.some(i => i.src.includes('light_ankle_socks_01.png'))
        && imgs.some(i => i.src.includes('ivory_sneakers_01.png'))
        && imgs.every(i => i.complete && i.naturalWidth > 0);
    }""")
    bright_info = pg2.evaluate("""(() => {
      const imgs = [...document.querySelectorAll('#layers img')];
      const srcs = imgs.map(i => i.getAttribute('src') || '');
      return {
        preset: window.__wd.preset,
        acc: window.__wd.equip.accessory,
        dress: window.__wd.equip.dress,
        bow: window.__wd.equip.hairAccessory,
        hasJac: srcs.some(s => s.endsWith('outerwear/dawn_sky_jacket_01.png')),
        hasTop: srcs.some(s => s.endsWith('tops/warm_ivory_top_01.png')),
        hasShorts: srcs.some(s => s.endsWith('bottoms/dawn_light_shorts_01.png')),
        hasSocks: srcs.some(s => s.endsWith('socks/light_ankle_socks_01.png')),
        hasShoes: srcs.some(s => s.endsWith('shoes/ivory_sneakers_01.png')),
        hasScarf: srcs.some(s => s.endsWith('accessories/soft_gray_scarf_01.png')),
        all160x200: imgs.every(i => i.naturalWidth === 160 && i.naturalHeight === 200),
      };
    })()""")
    check("Batch 3 切到 bright_dawnsky 加载 5 件 160x200 且保留已戴围巾",
          bright_info["preset"] == "bright_dawnsky" and bright_info["acc"] == "soft_gray_scarf_01"
          and bright_info["dress"] is None and bright_info["bow"] is None
          and bright_info["hasJac"] and bright_info["hasTop"] and bright_info["hasShorts"]
          and bright_info["hasSocks"] and bright_info["hasShoes"] and bright_info["hasScarf"]
          and bright_info["all160x200"],
          repr(bright_info))

    # Batch 4：切到 wrap_oatmeal（裹 · 燕麦斗篷）加载 4 件 160×200（dress+outerwear 合法叠穿）且保留已戴围巾
    pg2.evaluate("[...document.querySelectorAll('#wdPresets button')].find(b => b.textContent.includes('燕麦斗篷')).click()")
    wait_until(pg2, """() => {
      const imgs = [...document.querySelectorAll('#layers img')];
      return window.__wd.preset === 'wrap_oatmeal'
        && imgs.some(i => i.src.includes('oatmeal_hood_cloak_01.png'))
        && imgs.some(i => i.src.includes('cream_knit_dress_01.png'))
        && imgs.some(i => i.src.includes('warm_thick_socks_01.png'))
        && imgs.some(i => i.src.includes('oatmeal_plush_slippers_01.png'))
        && imgs.every(i => i.complete && i.naturalWidth === 160 && i.naturalHeight === 200);
    }""")
    wrap_info = pg2.evaluate("""(() => {
      const imgs = [...document.querySelectorAll('#layers img')];
      const srcs = imgs.map(i => i.src);
      return {
        preset: window.__wd.preset,
        acc: window.__wd.equip.accessory,
        top: window.__wd.equip.top,
        bottom: window.__wd.equip.bottom,
        bow: window.__wd.equip.hairAccessory,
        hasCloak: srcs.some(s => s.endsWith('outerwear/oatmeal_hood_cloak_01.png')),
        hasDress: srcs.some(s => s.endsWith('dresses/cream_knit_dress_01.png')),
        hasSocks: srcs.some(s => s.endsWith('socks/warm_thick_socks_01.png')),
        hasShoes: srcs.some(s => s.endsWith('shoes/oatmeal_plush_slippers_01.png')),
        hasScarf: srcs.some(s => s.endsWith('accessories/soft_gray_scarf_01.png')),
        all160x200: imgs.every(i => i.naturalWidth === 160 && i.naturalHeight === 200),
      };
    })()""")
    check("Batch 4 切到 wrap_oatmeal 加载 4 件 160x200（dress+outerwear 合法叠穿）且保留已戴围巾",
          wrap_info["preset"] == "wrap_oatmeal" and wrap_info["acc"] == "soft_gray_scarf_01"
          and wrap_info["top"] is None and wrap_info["bottom"] is None and wrap_info["bow"] is None
          and wrap_info["hasCloak"] and wrap_info["hasDress"]
          and wrap_info["hasSocks"] and wrap_info["hasShoes"] and wrap_info["hasScarf"]
          and wrap_info["all160x200"],
          repr(wrap_info))

    pg2.evaluate("document.querySelector('#wdAccessories button[data-item-id=\"soft_gray_scarf_01\"]').click()")
    wait_until(pg2, """() => window.__wd.equip.accessory === null
      && ![...document.querySelectorAll('#layers img')].some(i => i.src.includes('soft_gray_scarf_01.png'))""")
    check("Batch 1 再次点击浅奶灰围巾开关一键摘下",
          pg2.evaluate("window.__wd.equip.accessory === null"))

    # 复位回 default 套装，保持后续用例基线隔离
    pg2.evaluate("[...document.querySelectorAll('#wdPresets button')].find(b => b.textContent.trim() === '默认白毛套装').click()")
    wait_until(pg2, """() => window.__wd.preset === 'default' &&
      [...document.querySelectorAll('#layers img')].some(i => i.src.includes('lace_corset_01.png'))""")
    pg2.wait_for_timeout(150)

    # 统计面板：来自配置文件的 model 只能当文本，不许变成标签
    pg2.keyboard.press("Escape")   # 关衣橱
    pg2.wait_for_timeout(200)
    pg2.click("#pet", button="right")
    pg2.wait_for_timeout(250)
    pg2.click('#menu div[data-act="panel"]')   # 开设置（用量/Key 在这）
    pg2.wait_for_timeout(400)
    pg2.click('.pnav-item[data-sec="conn"]')
    pg2.wait_for_timeout(120)
    pg2.evaluate("document.querySelector('#stats').textContent")  # 触发一次读取
    check("用量面板把注入型 model 当纯文本显示",
          "<img src=x" in (pg2.text_content("#stats") or ""))
    check("用量面板里没有因此多出任何元素",
          pg2.evaluate("document.querySelectorAll('#stats img, #stats script').length") == 0)
    check("Key 状态如实标注加密存储",
          "加密" in (pg2.text_content("#keyState") or ""),
          repr(pg2.text_content("#keyState")))

    # 互斥自动解绑（v1.0 实机反馈）：穿着上装时点连衣裙 → 前端先脱上下装再穿裙，无缝不报错
    # （数据层校验一字未动：src/wardrobe.js 仍是互斥铁律的唯一权威）
    before = pg2.evaluate("JSON.stringify(window.__wd.equip)")
    pg2.keyboard.press("Escape")   # 关设置
    pg2.wait_for_timeout(200)
    pg2.click("#pet", button="right")
    pg2.wait_for_timeout(250)
    pg2.click('#menu div[data-act="wardrobe"]')   # 回衣橱做互斥解绑实测
    pg2.wait_for_timeout(300)
    pg2.evaluate("""(() => {const r=[...document.querySelectorAll('#wdSlots .wd-row')]
        .find(r => r.querySelector('.wd-slot').textContent === '连衣裙');
      r.querySelector('.wd-item').click();})()""")
    pg2.wait_for_timeout(400)
    after = pg2.evaluate("JSON.stringify(window.__wd.equip)")
    check("互斥自动解绑：点连衣裙自动脱上下装并穿上（状态如实变化）",
          after != before and '"dress":"gothic_black_01"' in after
          and '"top":null' in after and '"bottom":null' in after, repr(after))
    check("自动解绑丝滑无报错（气泡没有「穿不上」）",
          "穿不上" not in (pg2.text_content("#bubble") or ""),
          repr((pg2.text_content("#bubble") or "")[:30]))

    # 对话触发换装：程序状态、图层、历史记录三者一致
    pg2.keyboard.press("Escape")   # 设计变更：关闭按钮移除，ESC / 右键关闭面板
    pg2.wait_for_timeout(200)
    pg2.click("#pet", button="right")
    pg2.wait_for_timeout(250)
    pg2.click('#menu div[data-act="talk"]')
    pg2.wait_for_timeout(200)
    pg2.evaluate("runChat('换成哥特那套吧', {})")   # v1.0 方案二：输入条退役，直驱 runChat（同一 mock 换装路径）
    pg2.wait_for_timeout(900)
    check("换装后预设切到哥特",
          pg2.evaluate("window.__wd.preset") == "gothic")
    check("换装后 dress 真的穿上、上下装真的脱了",
          pg2.evaluate("window.__wd.equip.dress") == "gothic_black_01"
          and pg2.evaluate("window.__wd.equip.top") is None)
    n2 = pg2.evaluate("document.querySelectorAll('#layers .layer:not(.base)').length")
    check("屏幕图层同步为 6 个非素体层（默认 8 - 上装/下装/外套 + 连衣裙，含双层头发）", n2 == 6, "n=%s" % n2)
    check("换装客观汇报迁续：chat.js 承载客观事实行（chatNotice）",
          pg2.evaluate("fetch('chat.js').then(r => r.text()).then(t => t.includes('chatNotice'))"))
    pg2.screenshot(path=_get_screenshot_path("pw_wardrobe_gothic.png"))

    # 状态回落 + 无标记泄漏
    check("换装回复里不含标记文本",
          "[wear" not in (pg2.text_content("#bubble") or "")
          and "[state" not in (pg2.text_content("#bubble") or ""))
    pg2.wait_for_timeout(6200)
    check("气泡收起后状态回落 idle",
          pg2.evaluate("document.body.dataset.state") == "idle")

    # ---- 运动状态与方案 A 整像素步态 + 跨屏自适应体型档位验证 ----
    pet_w = pg2.evaluate("document.getElementById('pet').offsetWidth")
    expected_auto_w = pg2.evaluate(
        "window.PetDisplaySize.computePetDisplaySize({ availWidth: screen.availWidth, availHeight: screen.availHeight, dpr: devicePixelRatio, preset: 'auto' }).width"
    )
    check("默认 auto 体型按跨屏逻辑像素（avail/dpr）解耦计算（不跟随窗口宽）",
          abs(pet_w - expected_auto_w) <= 1, "width=%s expected=%s" % (pet_w, expected_auto_w))
    pg2.set_viewport_size({"width": 1280, "height": 800})
    pg2.wait_for_timeout(120)
    check("右键菜单已移除「体型」项（瘦身为 8 项，体型交给滚轮）",
          pg2.query_selector('#menu [data-act="petSize"]') is None)
    pg2.evaluate("""document.getElementById('pet').dispatchEvent(
        new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -120 }))""")
    pg2.wait_for_timeout(150)
    up_w = pg2.evaluate("document.getElementById('pet').offsetWidth")
    up_preset = pg2.evaluate("localStorage.getItem('life.device.petSizePreset')")
    expected_up_w = pg2.evaluate(
        "window.PetDisplaySize.computePetDisplaySize({ availWidth: screen.availWidth, availHeight: screen.availHeight, dpr: devicePixelRatio, preset: localStorage.getItem('life.device.petSizePreset') }).width"
    )
    pg2.evaluate("""document.getElementById('pet').dispatchEvent(
        new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 }))""")
    pg2.wait_for_timeout(150)
    pg2.evaluate("""document.getElementById('pet').dispatchEvent(
        new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: 120 }))""")
    pg2.wait_for_timeout(150)
    down_w = pg2.evaluate("document.getElementById('pet').offsetWidth")
    down_preset = pg2.evaluate("localStorage.getItem('life.device.petSizePreset')")
    expected_down_w = pg2.evaluate(
        "window.PetDisplaySize.computePetDisplaySize({ availWidth: screen.availWidth, availHeight: screen.availHeight, dpr: devicePixelRatio, preset: localStorage.getItem('life.device.petSizePreset') }).width"
    )
    check("悬停滚轮可在预设档位间单调放大/缩小并持久化",
          up_preset in ['mini', 'compact', 'medium', 'native', 'large']
          and down_preset in ['mini', 'compact', 'medium', 'native', 'large']
          and up_w > pet_w and abs(up_w - expected_up_w) <= 1
          and down_w < up_w and abs(down_w - expected_down_w) <= 1,
          "up=(%s,%s) down=(%s,%s) base=%s" % (up_preset, up_w, down_preset, down_w, pet_w))
    pg2.set_viewport_size({"width": 340, "height": 480})
    pg2.wait_for_timeout(80)
    pg2.evaluate("""(() => {
      if (typeof stageUi !== 'undefined' && stageUi) stageUi.setPetSizePreset('auto');
      localStorage.removeItem('life.device.petSizePreset');
    })()""")
    pg2.wait_for_timeout(80)
    pg2.evaluate("window.__motionCb && window.__motionCb({ state: 'walking', speed: 2, direction: 1, label: '行走' })")
    pg2.wait_for_timeout(150)
    check("运动状态桥接生效（body.dataset.motionState == 'walking'）",
          pg2.evaluate("document.body.dataset.motionState") == "walking")
    base_src = pg2.evaluate("document.querySelector('#layers img[data-slot=\"base\"]').src")
    check("方案 A：分层走动 base 槽保持纯净 L2 素体基座（绝不混入旧整装 walk 帧）",
          "base_pixel_chibi" in base_src and "walk/walk" not in base_src, "base_src=%s" % base_src)
    # 模拟脱掉衣物后再次走动：base 槽绝不复活衣物
    pg2.evaluate("window.deskpet.wardrobeSet('dress', null)")
    pg2.wait_for_timeout(200)
    pg2.evaluate("window.__motionCb && window.__motionCb({ state: 'walking', speed: 2, direction: 1, label: '行走' })")
    pg2.wait_for_timeout(150)
    undressed_base = pg2.evaluate("document.querySelector('#layers img[data-slot=\"base\"]').src")
    check("脱掉衣物后运动 base 仍为纯净 L2 素体（衣物绝不复活）",
          "base_pixel_chibi" in undressed_base and "walk/walk" not in undressed_base, "src=%s" % undressed_base)
    pg2.evaluate("window.__motionCb && window.__motionCb({ state: 'idle', label: '静止' })")
    pg2.wait_for_timeout(100)

    # ---- L2 8 态情绪表情差分端到端切换与回落 ----
    pg2.evaluate("""(() => {
      if (window.__animController) {
        window.__animController.isBlinking = false;
        window.__animController.eyeState = 'eye_open';
        window.__animController.nextBlinkTime = performance.now() + 60000;
      }
      setState('happy');
      if (window.__animController) window.__animController.tick();
    })()""")
    pg2.wait_for_timeout(60)
    happy_src = pg2.evaluate("document.querySelector('#layers img[data-slot=\"base\"]').src")
    happy_ds = pg2.evaluate("document.getElementById('figure').dataset.dialogueState")
    pg2.evaluate("""(() => {
      setState('embarrassed');
      if (window.__animController) window.__animController.tick();
    })()""")
    pg2.wait_for_timeout(60)
    emb_src = pg2.evaluate("document.querySelector('#layers img[data-slot=\"base\"]').src")
    check("L2 情绪表情端到端切换：setState('happy') / setState('embarrassed') 切换 base 图层表情 PNG",
          "base_pixel_chibi_expr_happy.png" in happy_src
          and happy_ds == "happy"
          and "base_pixel_chibi_expr_embarrassed.png" in emb_src,
          "happy=%s ds=%s emb=%s" % (happy_src, happy_ds, emb_src))

    p1_1_css = pg2.evaluate("""(() => {
      const out = {};
      for (const s of ['curious', 'embarrassed', 'sad']) {
        setState(s);
        if (window.__animController) window.__animController.tick();
        const cs = getComputedStyle(document.getElementById('figure'));
        out[s] = { anim: cs.animationName, filter: cs.filter };
      }
      return out;
    })()""")
    check("P1-1 分层像素模式下切换 curious / embarrassed / sad 时禁用旧 CSS 旋转与染色滤镜",
          all(p1_1_css[s]["anim"] == "none" and p1_1_css[s]["filter"] == "none" for s in ("curious", "embarrassed", "sad")),
          repr(p1_1_css))

    pg2.evaluate("""(() => {
      streaming = false;
      hideBubble();
      if (window.__animController) window.__animController.tick();
    })()""")
    pg2.wait_for_timeout(60)
    idle_src = pg2.evaluate("document.querySelector('#layers img[data-slot=\"base\"]').src")
    idle_ds = pg2.evaluate("document.getElementById('figure').dataset.dialogueState")
    check("L2 情绪表情回落：收起气泡回到 idle 后 base 图层恢复常态 base_pixel_chibi.png",
          idle_src.endswith("/base_pixel_chibi.png") and idle_ds == "idle",
          "idle=%s ds=%s" % (idle_src, idle_ds))

    # ---- P2-① 动作表情差分 + DRAG 状态机 + z=70 FX 叠层端到端验证 ----
    # 先暂停 RAF 循环并用确定性时钟步进，避免 600ms 动作窗口内竞态
    poke_check = pg2.evaluate("""async () => {
      const c = window.__animController;
      c.stop();
      let now = performance.now();
      c.now = () => now;
      c.setDialogueState('idle');
      c.poke();
      c.tick(now + 60);  // progress=0.10 (<0.35) -> poked_squint + poke_spark_0
      const waitFxReady = async () => {
        for (let i = 0; i < 40; i++) {
          const b = document.querySelector('#layers img[data-slot="base"]');
          const fx = document.querySelector('#layers img.fx[data-slot="fx"]');
          if (b && b.complete && b.naturalWidth > 0 && fx && fx.complete && fx.naturalWidth > 0) return;
          await new Promise(r => setTimeout(r, 20));
        }
      };
      await waitFxReady();
      const beat1 = {
        base: document.querySelector('#layers img[data-slot="base"]').getAttribute('src'),
        fx: document.querySelector('#layers img.fx[data-slot="fx"]')?.getAttribute('src'),
        z: document.querySelector('#layers img.fx[data-slot="fx"]')?.style.zIndex,
        bw: document.querySelector('#layers img[data-slot="base"]')?.naturalWidth,
        bh: document.querySelector('#layers img[data-slot="base"]')?.naturalHeight,
        fw: document.querySelector('#layers img.fx[data-slot="fx"]')?.naturalWidth,
        fh: document.querySelector('#layers img.fx[data-slot="fx"]')?.naturalHeight
      };
      c.tick(now + 240); // progress=0.40 (>=0.35 && <0.60) -> expr_curious + poke_spark_1
      await waitFxReady();
      const beat2 = {
        base: document.querySelector('#layers img[data-slot="base"]').getAttribute('src'),
        fx: document.querySelector('#layers img.fx[data-slot="fx"]')?.getAttribute('src')
      };
      c.tick(now + 420); // progress=0.70 (>=0.60) -> expr_curious, fx hidden
      const beat3FxCount = document.querySelectorAll('#layers img.fx').length;
      c.tick(now + 660); // finished -> idle
      return { beat1, beat2, beat3FxCount, endState: c.state };
    }""")
    check("P2-① POKE 2 拍切脸与 z=70 fx/poke_spark 实机渲染（160×200）",
          "action_poked_squint.png" in (poke_check["beat1"]["base"] or "")
          and "fx/poke_spark_0.png" in (poke_check["beat1"]["fx"] or "")
          and poke_check["beat1"]["z"] == "70"
          and poke_check["beat1"]["bw"] == 160 and poke_check["beat1"]["bh"] == 200
          and poke_check["beat1"]["fw"] == 160 and poke_check["beat1"]["fh"] == 200
          and "expr_curious.png" in (poke_check["beat2"]["base"] or "")
          and "fx/poke_spark_1.png" in (poke_check["beat2"]["fx"] or "")
          and poke_check["beat3FxCount"] == 0 and poke_check["endState"] == "idle",
          repr(poke_check))

    drag_sleep_check = pg2.evaluate("""async () => {
      const c = window.__animController;
      let t = c.now();
      const waitFxLoaded = async () => {
        for (let i = 0; i < 40; i++) {
          const b = document.querySelector('#layers img[data-slot="base"]');
          const fx = document.querySelector('#layers img.fx[data-slot="fx"]');
          if (b && b.complete && b.naturalWidth > 0 && fx && fx.complete && fx.naturalWidth > 0) return;
          await new Promise(r => setTimeout(r, 20));
        }
      };
      c.setDragging(true, 'e2e_drag');
      t = Math.floor((t + 560) / 560) * 560 + 10;
      c.now = () => t;
      c.tick(t);
      await waitFxLoaded();
      const d0 = {
        state: c.state,
        base: document.querySelector('#layers img[data-slot="base"]').getAttribute('src'),
        fx: document.querySelector('#layers img.fx')?.getAttribute('src'),
        fw: document.querySelector('#layers img.fx')?.naturalWidth,
        fh: document.querySelector('#layers img.fx')?.naturalHeight
      };
      t += 280;
      c.tick(t);
      await waitFxLoaded();
      const d1fx = document.querySelector('#layers img.fx')?.getAttribute('src');
      c.setDragging(false, 'e2e_drag_end');
      c.tick(t + 10);
      const dEndFx = document.querySelectorAll('#layers img.fx').length;

      c.setSleeping(true, 'e2e_sleep');
      t = Math.floor((t + 2400) / 2400) * 2400 + 20;
      c.tick(t);
      await waitFxLoaded();
      const s0 = {
        state: c.state,
        base: document.querySelector('#layers img[data-slot="base"]').getAttribute('src'),
        fx: document.querySelector('#layers img.fx')?.getAttribute('src'),
        fw: document.querySelector('#layers img.fx')?.naturalWidth,
        fh: document.querySelector('#layers img.fx')?.naturalHeight
      };
      t += 1200; // step +2 frames -> sleep_zzz_2
      c.tick(t);
      await waitFxLoaded();
      const s2fx = document.querySelector('#layers img.fx')?.getAttribute('src');
      c.setSleeping(false, 'e2e_wake');
      c.tick(t + 10);
      const sEndFx = document.querySelectorAll('#layers img.fx').length;
      return { d0, d1fx, dEndFx, s0, s2fx, sEndFx };
    }""")
    check("P2-① DRAG 切换 dragged 脸与 fx/drag_fluster_0..1（160×200），结束卸载 FX",
          drag_sleep_check["d0"]["state"] == "drag"
          and "action_dragged.png" in (drag_sleep_check["d0"]["base"] or "")
          and "fx/drag_fluster_0.png" in (drag_sleep_check["d0"]["fx"] or "")
          and drag_sleep_check["d0"]["fw"] == 160 and drag_sleep_check["d0"]["fh"] == 200
          and "fx/drag_fluster_1.png" in (drag_sleep_check["d1fx"] or "")
          and drag_sleep_check["dEndFx"] == 0,
          repr(drag_sleep_check["d0"]))
    check("P2-① SLEEP 切换 action_sleep 安睡脸与 fx/sleep_zzz_0..2（160×200），醒来卸载 FX",
          drag_sleep_check["s0"]["state"] == "sleep"
          and "action_sleep.png" in (drag_sleep_check["s0"]["base"] or "")
          and "fx/sleep_zzz_0.png" in (drag_sleep_check["s0"]["fx"] or "")
          and drag_sleep_check["s0"]["fw"] == 160 and drag_sleep_check["s0"]["fh"] == 200
          and "fx/sleep_zzz_2.png" in (drag_sleep_check["s2fx"] or "")
          and drag_sleep_check["sEndFx"] == 0,
          repr(drag_sleep_check["s0"]))

    micro_check = pg2.evaluate("""async () => {
      const c = window.__animController;
      let t = c.now();
      c.now = () => t;
      c.playAction('yawn', { duration: 1000, reason: 'e2e_yawn' });
      const stYawn = c.stateStartTime;
      t = stYawn + 500;
      c.tick(t);
      const yawnBase = document.querySelector('#layers img[data-slot="base"]').getAttribute('src');
      t = stYawn + 1100;
      c.tick(t);

      c.playAction('look_around', { duration: 1000, reason: 'e2e_look' });
      const stLook = c.stateStartTime;
      t = stLook + 100;
      c.tick(t);
      const lookL = document.querySelector('#layers img[data-slot="base"]').getAttribute('src');
      t = stLook + 600;
      c.tick(t);
      const lookR = document.querySelector('#layers img[data-slot="base"]').getAttribute('src');
      const fxCount = document.querySelectorAll('#layers img.fx').length;
      t = stLook + 1100;
      c.tick(t);

      // 恢复真实时钟并重启动画循环供后续真实鼠标交互用例使用
      c.now = () => performance.now();
      c.stateStartTime = performance.now();
      c.blinkStartTime = 0;
      c.nextBlinkTime = performance.now() + 5000;
      c.start();
      return { yawnBase, lookL, lookR, fxCount, endState: c.state };
    }""")
    check("P2-① YAWN / LOOK_AROUND 微动作切换 action_yawn 与 look_left/look_right 且无 FX",
          "action_yawn.png" in (micro_check["yawnBase"] or "")
          and "action_look_left.png" in (micro_check["lookL"] or "")
          and "action_look_right.png" in (micro_check["lookR"] or "")
          and micro_check["fxCount"] == 0 and micro_check["endState"] == "idle",
          repr(micro_check))

    # ---- P2-② SLEEP 星月被窝团子 + SIT 抱枕坐歇跨套装（default/casual/gothic）E2E 与零残留复原 ----
    cozy_check = pg2.evaluate("""async () => {
      const c = window.__animController;
      c.stop();
      let t = c.now();
      c.now = () => t;
      const waitImg = async (sel) => {
        for (let i = 0; i < 60; i++) {
          const el = document.querySelector(sel);
          if (el && el.complete && el.naturalWidth > 0) return el;
          await new Promise(r => setTimeout(r, 20));
        }
        return document.querySelector(sel);
      };
      const waitPresetApplied = async (preset, expectedNeedle) => {
        await window.deskpet.wardrobePreset(preset);
        for (let i = 0; i < 80; i++) {
          const imgs = [...document.querySelectorAll('#layers img.layer')];
          if (window.__wd.preset === preset
              && (!expectedNeedle || imgs.some(el => (el.getAttribute('src') || '').includes(expectedNeedle)))
              && imgs.every(el => el.complete && el.naturalWidth > 0)) {
            return;
          }
          await new Promise(r => setTimeout(r, 20));
        }
      };
      const allLayersClean = () => {
        const imgs = [...document.querySelectorAll('#layers img.layer')];
        const props = document.querySelectorAll('#layers img[data-slot="posePropBack"], #layers img[data-slot="posePropFront"]').length;
        const fx = document.querySelectorAll('#layers img.fx').length;
        const clean = imgs.every(el => el.style.display === '' && el.style.clipPath === '' && el.style.transform === '');
        return { props, fx, clean, count: imgs.length };
      };

      // 1. SLEEP on default preset
      await waitPresetApplied('default', 'white_tech_jacket_01.png');
      c.setSleeping(true, 'e2e_p2_sleep');
      t = Math.floor((t + 3200) / 3200) * 3200 + 50;
      c.tick(t);
      const sb0 = await waitImg('#layers img[data-slot="posePropBack"]');
      const sf0 = await waitImg('#layers img[data-slot="posePropFront"]');
      const sfx = await waitImg('#layers img.fx[data-slot="fx"]');
      const baseEl = document.querySelector('#layers img[data-slot="base"]');
      const hiddenSleep = ['socks', 'top', 'bottom', 'outerwear', 'shoes'].every(slot => {
        const el = document.querySelector(`#layers img[data-slot="${slot}"]`);
        return el && el.style.display === 'none';
      });
      const sleepSnap0 = {
        backSrc: sb0?.getAttribute('src'),
        backZ: sb0?.style.zIndex,
        backW: sb0?.naturalWidth,
        backH: sb0?.naturalHeight,
        frontSrc: sf0?.getAttribute('src'),
        frontZ: sf0?.style.zIndex,
        frontW: sf0?.naturalWidth,
        frontH: sf0?.naturalHeight,
        baseClip: baseEl?.style.clipPath,
        baseTrans: baseEl?.style.transform,
        fxTrans: sfx?.style.transform,
        hiddenSleep
      };
      t += 800; // half of cycleMs=1600 -> frame 1
      c.tick(t);
      await waitImg('#layers img[data-slot="posePropFront"]');
      const sleepFront1 = document.querySelector('#layers img[data-slot="posePropFront"]')?.getAttribute('src');
      c.setSleeping(false, 'e2e_p2_wake');
      c.tick(t + 16);
      const sleepAfterClean = allLayersClean();

      // 2. SIT across default / casual / gothic / quiet_mistblue / bright_dawnsky / wrap_oatmeal
      const sitResults = {};
      for (const [preset, needle, checkSlot] of [
        ['default', 'white_tech_jacket_01.png', 'outerwear'],
        ['casual', 'gray_tee_01.png', 'top'],
        ['gothic', 'gothic_black_01.png', 'dress'],
        ['quiet_mistblue', 'mistblue_cardigan_01.png', 'outerwear'],
        ['bright_dawnsky', 'dawn_sky_jacket_01.png', 'outerwear'],
        ['wrap_oatmeal', 'oatmeal_hood_cloak_01.png', 'outerwear'],
      ]) {
        await waitPresetApplied(preset, needle);
        c.playAction('sit', { duration: 12000, reason: 'e2e_sit_' + preset });
        t = Math.floor((t + 2800) / 2800) * 2800 + 50;
        c.tick(t);
        const cb0 = await waitImg('#layers img[data-slot="posePropBack"]');
        const cf0 = await waitImg('#layers img[data-slot="posePropFront"]');
        const bEl = document.querySelector('#layers img[data-slot="base"]');
        const uEl = document.querySelector(`#layers img[data-slot="${checkSlot}"]`);
        const legSlots = (preset === 'gothic' || preset === 'wrap_oatmeal') ? ['socks', 'shoes']
          : preset === 'quiet_mistblue' ? ['socks', 'bottom']
          : ['socks', 'shoes', 'bottom'];
        const hiddenLegs = legSlots.every(slot => {
          const el = document.querySelector(`#layers img[data-slot="${slot}"]`);
          return el && el.style.display === 'none';
        }) && (preset !== 'quiet_mistblue' || !document.querySelector('#layers img[data-slot="shoes"]'));
        const baseClip = bEl?.style.clipPath;
        const baseTrans = bEl?.style.transform;
        const upperClip = uEl?.style.clipPath;
        const upperTrans = uEl?.style.transform;
        const f0Src = cf0?.getAttribute('src');
        t += 700; // half of cycleMs=1400 -> frame 1
        c.tick(t);
        await waitImg('#layers img[data-slot="posePropFront"]');
        const f1Src = document.querySelector('#layers img[data-slot="posePropFront"]')?.getAttribute('src');
        c.poke();
        t += 700; // finish poke back to idle
        c.tick(t);
        const afterClean = allLayersClean();
        sitResults[preset] = {
          backSrc: cb0?.getAttribute('src'),
          backZ: cb0?.style.zIndex,
          backW: cb0?.naturalWidth,
          backH: cb0?.naturalHeight,
          front0Src: f0Src,
          front1Src: f1Src,
          frontZ: cf0?.style.zIndex,
          frontW: cf0?.naturalWidth,
          frontH: cf0?.naturalHeight,
          baseClip,
          baseTrans,
          upperClip,
          upperTrans,
          hiddenLegs,
          afterClean
        };
      }

      // 恢复默认套装与真实时钟，确保后续用例基线整洁
      await waitPresetApplied('default', 'white_tech_jacket_01.png');
      c.now = () => performance.now();
      c.stateStartTime = performance.now();
      c.blinkStartTime = 0;
      c.nextBlinkTime = performance.now() + 5000;
      c.start();
      return { sleepSnap0, sleepFront1, sleepAfterClean, sitResults };
    }""")
    check("P2-② SLEEP 星月被窝 z=0/46(160×200) 2帧呼吸 + 素体裁62%/下沉20%/Zzz同步 + 唤醒零残留",
          "props/sleep_pillow_back.png" in (cozy_check["sleepSnap0"]["backSrc"] or "")
          and cozy_check["sleepSnap0"]["backZ"] == "0"
          and cozy_check["sleepSnap0"]["backW"] == 160 and cozy_check["sleepSnap0"]["backH"] == 200
          and "props/sleep_quilt_front_0.png" in (cozy_check["sleepSnap0"]["frontSrc"] or "")
          and cozy_check["sleepSnap0"]["frontZ"] == "46"
          and cozy_check["sleepSnap0"]["frontW"] == 160 and cozy_check["sleepSnap0"]["frontH"] == 200
          and "props/sleep_quilt_front_1.png" in (cozy_check["sleepFront1"] or "")
          and "62%" in (cozy_check["sleepSnap0"]["baseClip"] or "")
          and cozy_check["sleepSnap0"]["baseTrans"] == "translateY(20%)"
          and cozy_check["sleepSnap0"]["fxTrans"] == "translateY(20%)"
          and cozy_check["sleepSnap0"]["hiddenSleep"]
          and cozy_check["sleepAfterClean"]["props"] == 0
          and cozy_check["sleepAfterClean"]["fx"] == 0
          and cozy_check["sleepAfterClean"]["clean"],
          repr(cozy_check["sleepSnap0"]))
    check("P2-② SIT 抱枕坐歇跨 default/casual/gothic/quiet_mistblue/bright_dawnsky/wrap_oatmeal(160×200) 裁33%下沉15% + 受戳零残留复原",
          all(
              "props/sit_cushion_back.png" in (cozy_check["sitResults"][p]["backSrc"] or "")
              and cozy_check["sitResults"][p]["backZ"] == "0"
              and cozy_check["sitResults"][p]["backW"] == 160 and cozy_check["sitResults"][p]["backH"] == 200
              and "props/sit_cushion_front_0.png" in (cozy_check["sitResults"][p]["front0Src"] or "")
              and "props/sit_cushion_front_1.png" in (cozy_check["sitResults"][p]["front1Src"] or "")
              and cozy_check["sitResults"][p]["frontZ"] == "46"
              and cozy_check["sitResults"][p]["frontW"] == 160 and cozy_check["sitResults"][p]["frontH"] == 200
              and "33%" in (cozy_check["sitResults"][p]["baseClip"] or "")
              and cozy_check["sitResults"][p]["baseTrans"] == "translateY(15%)"
              and "33%" in (cozy_check["sitResults"][p]["upperClip"] or "")
              and cozy_check["sitResults"][p]["upperTrans"] == "translateY(15%)"
              and cozy_check["sitResults"][p]["hiddenLegs"]
              and cozy_check["sitResults"][p]["afterClean"]["props"] == 0
              and cozy_check["sitResults"][p]["afterClean"]["clean"]
              for p in ("default", "casual", "gothic", "quiet_mistblue", "bright_dawnsky", "wrap_oatmeal")
          ),
          repr(cozy_check["sitResults"]))

    # 真实鼠标按住拖拽：按下未跨过 6px 位移门槛不进入 DRAG，跨过 >6px 后才触发 DRAG + fx/drag_fluster，松手后恢复 idle 并卸载 FX
    bb_drag = pg2.evaluate("""(()=>{const r=document.getElementById('pet').getBoundingClientRect();
        return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+40)};})()""")
    pg2.mouse.move(bb_drag["x"], bb_drag["y"])
    pg2.mouse.down()
    pg2.mouse.move(bb_drag["x"] + 2, bb_drag["y"] + 2, steps=1)
    pg2.wait_for_timeout(60)
    pre_drag = pg2.evaluate("""(() => ({
      state: window.__animController && window.__animController.state,
      base: document.querySelector('#layers img[data-slot="base"]')?.getAttribute('src') || '',
      fxCount: document.querySelectorAll('#layers img.fx').length
    }))()""")
    check("P0-2 按下且未跨过 6px 位移门槛时不误触发 DRAG 慌张脸与 FX",
          pre_drag["state"] != "drag"
          and "action_dragged.png" not in pre_drag["base"]
          and pre_drag["fxCount"] == 0,
          repr(pre_drag))
    pg2.mouse.move(bb_drag["x"] + 20, bb_drag["y"] + 8, steps=3)
    wait_until(pg2, """() => {
      const b = document.querySelector('#layers img[data-slot="base"]');
      const fx = document.querySelector('#layers img.fx[data-slot="fx"]');
      return window.__animController && window.__animController.state === 'drag'
        && b && b.getAttribute('src').includes('action_dragged.png')
        && fx && fx.getAttribute('src').includes('drag_fluster_');
    }""")
    pg2.wait_for_timeout(40)
    pg2.mouse.up()
    wait_until(pg2, """() => window.__animController && window.__animController.state === 'idle'
      && document.querySelectorAll('#layers img.fx').length === 0""")
    pg2.wait_for_timeout(80)
    check("真实 DOM mousedown 拖拽跨过 6px 联动进入 DRAG 与 fx/drag_fluster，mouseup 自动回落",
          pg2.evaluate("document.querySelectorAll('#layers img.fx').length") == 0
          and pg2.evaluate("window.__animController.state") == "idle")

    # ---- v0.8 本地活动上报：戳一下就要被主进程看见 ----
    # 判据是"渲染端只报事件、不自己算账"：所以这里只看有没有把 click 送出去，
    # 不看触发结果（触发由 test/trigger.test.js 与 main 层各自钉）。
    pg2.evaluate("window.__calls.length = 0")
    pg2.click("#pet")
    pg2.wait_for_timeout(120)
    acts = [c for c in pg2.evaluate("window.__calls") if c[0] == "activity"]
    check("点一下立绘会上报 activity('click')（不然她永远不知道你戳过我）",
          acts == [["activity", "click"]], repr(acts))

    # 拖拽：只有真的挪过才算"被拖了一下"，纯失焦收尾不许伪造
    pg2.evaluate("window.__calls.length = 0")
    bb = pg2.evaluate("""(()=>{const r=document.getElementById('pet').getBoundingClientRect();
        return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+40)};})()""")
    pg2.mouse.move(bb["x"], bb["y"]); pg2.mouse.down()
    pg2.mouse.move(bb["x"] + 40, bb["y"] + 10, steps=5)
    pg2.wait_for_timeout(80); pg2.mouse.up()
    pg2.wait_for_timeout(120)
    drags = [c[1] for c in pg2.evaluate("window.__calls") if c[0] == "activity"]
    check("真的拖动后上报 activity('drag')", "drag" in drags, repr(drags))
    check("拖动结束时那一下 click 不算戳（moved>6 会被提前 return，不重复计数）",
          "click" not in drags, repr(drags))
    pg2.evaluate("window.__calls.length = 0")
    pg2.mouse.move(bb["x"], bb["y"]); pg2.mouse.down()
    pg2.wait_for_timeout(60)
    pg2.evaluate("window.dispatchEvent(new Event('blur'))")   # 按住不动就失焦
    pg2.wait_for_timeout(120)
    pg2.mouse.up()
    pg2.wait_for_timeout(120)
    acts3 = [c[1] for c in pg2.evaluate("window.__calls") if c[0] == "activity"]
    check("按住没挪动就收尾时不伪造 drag（没发生的事就是没发生）",
          "drag" not in acts3, repr(acts3))
    # 原位置按下再松开本来就是"戳一下"，浏览器会派发 click —— 报 click 是对的。
    # 这条同时说明上一句为什么不写死成 == []：判据要按语义，不是按实现方便。
    check("同一位置按下再松开算一次戳（不因为进过拖拽态就吞掉）",
          "click" in acts3, repr(acts3))

    # ---- 主动搭话：提案要原样带回去，被拒时这一轮当没发生过 ----
    offer = {"kind": "poke", "at": __import__("time").time() * 1000,
             "reason": "用户在 8 秒内戳了你 6 下", "hint": "喊痒"}
    pg2.evaluate("o => { window.__offer = o; window.__decline = false; }", offer)
    # 礼貌闸门的前提先归零：面板/记录开着、输入框有字或有焦点、上一条气泡还没收。
    # 气泡必须先收 —— 不然这三条测的是"闸门拦住了"，不是各自那件事。
    pg2.evaluate("""(()=>{window.__calls.length=0;
        document.getElementById('panel').classList.add('hidden');
        document.body.classList.remove('showlog');
        const inp=document.getElementById('input'); if(inp){inp.value=''; inp.blur();}
        streaming=false; hideBubble();})()""")
    pg2.evaluate("tryProactive()")
    pg2.wait_for_timeout(400)
    sends = [c for c in pg2.evaluate("window.__calls") if c[0] == "send"]
    check("拿到提案后发出去时把 offer 原样带回（主进程靠它记账）",
          len(sends) == 1 and sends[0][2] and '"kind":"poke"' in sends[0][2],
          repr(sends))
    check("主动搭话的话照常用同一条上屏路径（不另写一套渲染）",
          "谁一直戳我" in (pg2.text_content("#bubble") or ""),
          repr(pg2.text_content("#bubble")))
    check("被拒零伪造迁续：chat.js declined 分支不写她的话",
          pg2.evaluate("fetch('chat.js').then(r => r.text()).then(t => t.includes('declined') && !t.includes('你：'))"))
    check("单一事实源唯一：preload 仍声明 chat-history 通道",
          pg2.evaluate("fetch('preload.js').then(r => r.text()).then(t => t.includes('chat-history'))"))

    # 被拒（提案过期）：气泡、记录、光标都不许留下痕迹
    pg2.evaluate("""(()=>{window.__decline = true; window.__calls.length = 0;
        streaming=false; hideBubble();})()""")
    pg2.evaluate("tryProactive()")
    pg2.wait_for_timeout(400)
    check("被拒后零残留（无账本可留，DOM 干净）",
          pg2.evaluate("document.querySelectorAll('#logBody, #log').length") == 0)
    check("被拒后气泡收起（不顶着空气泡卡在 thinking）",
          pg2.evaluate("document.getElementById('bubble').classList.contains('hidden')"))
    check("被拒后状态回落 idle",
          pg2.evaluate("document.body.dataset.state") == "idle")
    check("被拒后 busy 已释放（不把她永久锁住）",
          pg2.evaluate("busy === false && streaming === false"))

    # 礼貌闸门：用户正在打字时，提案必须被拒且**不发请求**（不白烧钱）。
    # 直接改 input.value 而不是走 fill()：闸门看的是"有没有内容/有没有焦点"，
    # 与输入栏可见无关，用菜单打开输入栏只会把这条测成一串前置动作。
    pg2.evaluate("window.__decline = false; window.__calls.length = 0")
    pg2.evaluate("""(()=>{streaming=false; hideBubble();
        window.__chatBusyCb({busy:true});})()""")   # v1.0：「用户正在打字」演进为「对话窗正在对话」
    pg2.evaluate("tryProactive()")
    pg2.wait_for_timeout(300)
    check("对话窗正在对话时不开口（chatBusy 闸）",
          "谁一直戳我" not in (pg2.text_content("#bubble") or ""),
          repr(pg2.text_content("#bubble")))
    check("而且一次请求都不发（拒绝发生在花钱之前）",
          [c for c in pg2.evaluate("window.__calls") if c[0] == "send"] == [],
          repr(pg2.evaluate("window.__calls")))
    pg2.evaluate("window.__chatBusyCb({busy:false})")   # 对话结束，闸门放开（旧「留焦点也拦」随输入条退役）
    # 上一条成功开口后气泡还开着，会撞另一条闸门（"上一条还没说完"）；
    # 这里要测的是"不打扰"这一条，先把无关的变量归零。
    pg2.evaluate("streaming=false; hideBubble()")
    pg2.wait_for_timeout(60)
    # 前提复核：这条闸门若不让发，上面那句判据就是空转
    pg2.evaluate("window.__calls.length = 0")
    pg2.evaluate("tryProactive()")
    pg2.wait_for_timeout(300)
    check("测试前提：chatBusy 放开后同一个提案就能发出去（上一条不是空转）",
          len([c for c in pg2.evaluate("window.__calls") if c[0] == "send"]) == 1,
          repr(pg2.evaluate("window.__calls")))
    pg2.evaluate("window.__offer = null")
    pg2.evaluate("streaming=false; hideBubble()")
    pg2.wait_for_timeout(100)

    # 提案为 null 时什么都不做（45 秒滴答里绝大多数轮次都是这种）
    pg2.evaluate("window.__calls.length = 0")
    pg2.evaluate("tryProactive()")
    pg2.wait_for_timeout(200)
    check("主进程说「这次别说」时不发请求",
          [c for c in pg2.evaluate("window.__calls") if c[0] == "send"] == [],
          repr(pg2.evaluate("window.__calls")))

    # ---- 90 秒静默闸只管 idle，不管 poke ----
    # 这是第一版真实踩到的坑：被戳本身就是"现在方便"的意思，
    # 拿静默闸去挡连戳提案会把 poke 这条路整个饿死（永远开不了口）。
    idle_offer = {"kind": "idle", "at": __import__("time").time() * 1000,
                  "reason": "用户已经离开 31 分钟", "hint": "轻声说一句"}
    poke_offer = dict(idle_offer, kind="poke", reason="用户在 8 秒内戳了你 5 下")
    pg2.evaluate("""(([io, po]) => {
        streaming = false; hideBubble();
        const inp = document.getElementById('input'); if (inp) { inp.value = ''; inp.blur(); }
        noteUserAct();                     // 假装"3 秒前刚互动过"
        window.__offer = io; window.__decline = false; window.__calls.length = 0;
        window.__poke = po;
        // 闸门状态要在**任何发送之前**采：一旦开口，气泡开着就会另外拦住两条。
        window.__gates = [politeToSpeak('idle'), politeToSpeak('poke')];
      })""", [idle_offer, poke_offer])
    pg2.evaluate("tryProactive()")
    pg2.wait_for_timeout(250)
    check("刚互动过就来的 idle 提案被礼貌闸拦下（不追着人说话）",
          [c for c in pg2.evaluate("window.__calls") if c[0] == "send"] == [],
          repr(pg2.evaluate("window.__calls")))
    pg2.evaluate("window.__offer = window.__poke")
    pg2.evaluate("tryProactive()")
    pg2.wait_for_timeout(250)
    check("同样刚互动过，poke 提案照样开口（被戳本身就是「方便」的意思）",
          len([c for c in pg2.evaluate("window.__calls") if c[0] == "send"]) == 1,
          repr(pg2.evaluate("window.__calls")))
    check("测试前提：这一刻闸门确实是「idle 不许、poke 许」（否则上两条同为空转）",
          pg2.evaluate("window.__gates[0] === false && window.__gates[1] === true"),
          repr(pg2.evaluate("window.__gates")))
    pg2.evaluate("window.__offer = null; streaming=false; hideBubble()")
    pg2.wait_for_timeout(100)

    check("mock 路径全程无 JS 报错", not errs2, "; ".join(errs2[:3]))
    pg2.close()

    # 状态机：发送后 body 应挂上 data-state
    pg.evaluate("void runChat('再测一句状态', {})")   # v1.0：直驱 runChat；void 防 evaluate 等完 promise（否则查不到 thinking 中途态）
    pg.wait_for_timeout(400)
    state = pg.evaluate("document.body.dataset.state")
    check("发送时进入 thinking 状态", state == "thinking", repr(state))
    pg.wait_for_timeout(2600)
    check("状态标记不会显示在气泡里",
          "[state" not in (pg.text_content("#bubble") or ""))
    # 预览分支也要走收尾生命周期：流式结束后应自动回落 idle
    state_done = pg.evaluate("document.body.dataset.state")
    check("预览模式回复结束后状态回落 idle", state_done == "idle", repr(state_done))

    # 定格 Bug 回归：单次情绪动画必须把 breathe 串在后面，否则播完不再呼吸
    pg.evaluate("document.body.dataset.state='happy'")
    anim = pg.evaluate("getComputedStyle(document.querySelector('#figure')).animationName")
    check("happy 状态动画串了 breathe（不会定格）",
          "bounce" in anim and "breathe" in anim, repr(anim))
    pg.evaluate("document.body.dataset.state='idle'")

    # 气泡收起后状态应回落 idle（不永久挂着 data-state）
    state_after = pg.evaluate("document.body.dataset.state")
    check("手动复位后可回到 idle", state_after == "idle", repr(state_after))

    # ---- 表情之间的"衔接"（Gemini v0.8.3 提议的三个方向） ----
    # 1) 眨眼不许再把状态动画整个顶掉。旧写法 blink 挂 #figure，
    #    animation-name 是覆盖属性 -> tilt/sway 被 blink 抢走，180ms 后从 0%
    #    重播，倾角被硬拉回 0（实测跳 2.23 度）。现在 blink 挂 #sprite/#layers。
    pg.evaluate("setState('curious')")
    pg.wait_for_timeout(400)
    ang_before = pg.evaluate("""(() => { const t = getComputedStyle(
        document.getElementById('figure')).transform;
        const n = (!t || t === 'none') ? [1,0] : t.slice(t.indexOf('(')+1,
          t.lastIndexOf(')')).split(',').map(Number);
        return Math.atan2(n[1], n[0]) * 180 / Math.PI; })()""")
    check("测试前提：curious 跑到中段时倾角非 0（否则下面的跳变判据是空转）",
          abs(ang_before) > 0.5, "%.2f°" % ang_before)
    pg.evaluate("window.__ang = []; clearInterval(window.__aid); window.__aid = setInterval(() => {"
                " const t = getComputedStyle(document.getElementById('figure')).transform;"
                " const n = (!t || t === 'none') ? [1,0] :"
                " t.slice(t.indexOf('(')+1, t.lastIndexOf(')')).split(',').map(Number);"
                " window.__ang.push(Math.atan2(n[1], n[0]) * 180 / Math.PI); }, 16)")
    pg.wait_for_timeout(300)
    pg.evaluate("blink()")
    pg.wait_for_timeout(700)
    pg.evaluate("clearInterval(window.__aid)")
    angs = pg.evaluate("window.__ang")
    jump = max(abs(angs[i + 1] - angs[i]) for i in range(len(angs) - 1))
    check("眨眼时倾角不跳回 0（旧实测最大跳 2.23°）", jump < 0.5,
          "max jump %.3f°" % jump)
    check("眨眼期间 #figure 仍跑着状态动画",
          pg.evaluate("getComputedStyle(document.getElementById('figure'))"
                      ".animationName").find("tilt") >= 0,
          repr(pg.evaluate("getComputedStyle(document.getElementById('figure'))"
                           ".animationName")))
    # 眨眼动画本身只有 .18s，等不到就没了 —— 直接挂类再读，测的是那条 CSS 规则
    pg.evaluate("pet.classList.add('blink')")
    check("眨眼动画落在 #sprite 上（真正被眨的那个元素）",
          "blink" in pg.evaluate("getComputedStyle(document.getElementById('sprite'))"
                                 ".animationName"))
    check("挂上 blink 时 #figure 的 tilt 没被顶掉（两条并行）",
          pg.evaluate("getComputedStyle(document.getElementById('figure'))"
                      ".animationName").find("tilt") >= 0,
          repr(pg.evaluate("getComputedStyle(document.getElementById('figure'))"
                           ".animationName")))
    pg.evaluate("pet.classList.remove('blink')")
    pg.evaluate("setState('idle')")
    pg.wait_for_timeout(400)
    # 2) 状态之间切换要有一下遮掩微动（差分表情图我们没有，能做的就是这个）。
    #    判据按"该触发的触发、不该触发的别触发"两头查。
    pg.evaluate("pet.classList.remove('state-switch'); setState('happy')")
    check("切到不同状态时挂上 state-switch", pg.evaluate("pet.classList.contains('state-switch')"))
    check("微动落在 #sprite 上而不是 #figure（不顶掉状态动画）",
          "face-switch" in pg.evaluate("getComputedStyle(document.getElementById('sprite'))"
                                       ".animationName"),
          pg.evaluate("getComputedStyle(document.getElementById('figure')).animationName"))
    check("挂微动时 #figure 的动画仍是新状态的（bounce）",
          "bounce" in pg.evaluate("getComputedStyle(document.getElementById('figure'))"
                                  ".animationName"))
    pg.wait_for_timeout(300)
    check("180ms 后微动类自动摘掉（不常驻）",
          not pg.evaluate("pet.classList.contains('state-switch')"))
    # 先落回 idle 并等微动跑完，再测"重复同一状态" —— 顺序反了的话，
    # 这一次 setState('idle') 是 happy -> idle 的真切换，本来就该挂类。
    pg.evaluate("setState('idle')")
    pg.wait_for_timeout(300)
    check("测试前提：已落回 idle 且类已摘（否则下一条是空转）",
          pg.evaluate("document.body.dataset.state") == 'idle'
          and not pg.evaluate("pet.classList.contains('state-switch')"))
    # 重复同一状态不许再触发：hideBubble / finish 都会调 setState('idle')，
    # 守不住就是"每收一次气泡她抖一下"
    pg.evaluate("setState('idle'); setState('idle')")
    check("重复 setState('idle') 不触发微动",
          not pg.evaluate("pet.classList.contains('state-switch')"))
    check("测试前提：上面这条不是空转（切到别的状态确实会挂上）",
          pg.evaluate("setState('sad'); pet.classList.contains('state-switch')") is True)
    pg.evaluate("setState('idle')")
    pg.wait_for_timeout(300)
    check("切换微动不会常驻（跑完就摘干净）",
          not pg.evaluate("pet.classList.contains('state-switch')"))
    # 启动即 idle 那条挪到页面刚加载处测（见文件开头），在这里测会被
    # 上面无数次 setState 覆盖掉，测不到"启动"这件事。

    # 3) 表情之间切换的明暗变化要有过渡，不能硬切。根因是 transition-duration
    #    实测 0s —— 写了 transition 没给时长等于没写。修在 style.css 的 #figure。
    check("测试前提：#figure 的 filter 有非零过渡时长",
          pg.evaluate("getComputedStyle(document.getElementById('figure'))"
                      ".transitionDuration").startswith("0.2"),
          pg.evaluate("getComputedStyle(document.getElementById('figure'))"
                      ".transitionDuration"))
    pg.evaluate("setState('sad')")
    filts = []
    for _ in range(8):          # 8 x 40ms = 320ms > .2s 过渡时长，能采到终点
        filts.append(pg.evaluate("getComputedStyle(document.getElementById('figure'))"
                                 ".filter"))
        pg.wait_for_timeout(40)
    check("切到 sad 时 filter 有中间值（旧实测 6 次采样只有 1 种 = 硬切）",
          len(set(filts)) >= 3, "%d 种" % len(set(filts)))
    check("过渡终点确实是 sad 的目标值",
          "brightness(0.88)" in filts[-1] and "saturate(0.7)" in filts[-1],
          repr(filts[-1]))
    pg.evaluate("setState('idle')")
    pg.wait_for_timeout(400)
    # transform 不许一起加 transition：它由 animation 全程接管，会跟关键帧抢属性
    check("过渡只作用于 filter（transform 交给 animation）",
          pg.evaluate("getComputedStyle(document.getElementById('figure'))"
                      ".transitionProperty") == "filter",
          pg.evaluate("getComputedStyle(document.getElementById('figure'))"
                      ".transitionProperty"))

    # 4) relayout 不许把已收起的气泡复活（Gemini #1 说对了方向，这里是回归）
    vis_js = ("!bubble.classList.contains('hidden') &&"
              "getComputedStyle(bubble).display !== 'none'")
    pg.evaluate("streaming = false; hideBubble(); lastText = '上一句话';")
    check("测试前提：气泡此刻是收起的", not pg.evaluate(vis_js))
    pg.evaluate("relayout()")
    pg.wait_for_timeout(60)
    check("relayout 不复活已收起的气泡（旧实测会复活且永久挂屏）",
          not pg.evaluate(vis_js))
    # 反过来：开着时必须重排，否则这条判据就成了"干脆不重排"
    pg.evaluate("lastText = ''; render('长文本占位'); bubble.classList.remove('hidden');"
                "document.documentElement.style.setProperty('--bubble-max', '90px');")
    pg.evaluate("relayout()")
    pg.wait_for_timeout(60)
    check("开着的气泡 relayout 后仍在（重排没被一起砍掉）",
          pg.evaluate(vis_js) and "长文本占位" in (pg.text_content("#bubble") or ""),
          repr(pg.text_content("#bubble")))
    check("测试前提：relayout 会按当前立绘重算 --bubble-max",
          pg.evaluate("getComputedStyle(document.documentElement)"
                      ".getPropertyValue('--bubble-max')").strip() != "90px",
          pg.evaluate("getComputedStyle(document.documentElement)"
                      ".getPropertyValue('--bubble-max')"))
    pg.evaluate("hideBubble(); streaming = false;")
    pg.wait_for_timeout(80)

    # 5) 拖拽：窗外松手后 buttons=0 立刻收尾（比任何计时器都快），
    #    而"按住停一下再拖"不再被 700ms 误杀。
    # 前面几段把设置面板和 talking 态留着了 —— 面板会盖住立绘，
    # 鼠标落在面板上而不是 #pet 上（实测命中 #stats）。先复位再测拖拽。
    pg.evaluate("panel.classList.add('hidden'); setTalking(false);"
                "streaming = false; hideBubble();")
    pg.wait_for_timeout(150)

    def pet_center(reset=True):
        """预览模式下拖的是 #pet 自己（没有窗口可挪），每做一遍手势都会把她
        越拖越远 —— 实测漂到 +1188px 之后鼠标再也点不到她，下一段就从
        "拖不动"变成"前提不成立"。所以每次取中心前先把内联定位清掉。"""
        if reset:
            pg.evaluate("(() => { const s = document.getElementById('pet').style;"
                        " s.left = ''; s.bottom = ''; })()")
            pg.wait_for_timeout(80)
        return pg.evaluate("""(() => { const r = document.getElementById('pet')
            .getBoundingClientRect();
          return { x: Math.round(r.left + r.width / 2),
                   y: Math.round(r.top + 40) }; })()""")

    pb2 = pet_center()
    pg.mouse.move(pb2["x"], pb2["y"])
    pg.mouse.down()
    pg.mouse.move(pb2["x"] + 30, pb2["y"], steps=3)
    pg.wait_for_timeout(80)
    check("测试前提：正在拖拽", pg.evaluate("dragging"))
    # 窗外松手 = 没有 mouseup，只有一个 buttons=0 的 mousemove 进来
    pg.evaluate("""(() => { const r = document.getElementById('pet').getBoundingClientRect();
      window.dispatchEvent(new MouseEvent('mousemove', {
        screenX: r.x + 300, screenY: r.y + 80, clientX: 300, clientY: 80,
        buttons: 0, bubbles: true })); })()""")
    pg.wait_for_timeout(60)
    check("buttons=0 的 mousemove 立刻收尾（不必等看门狗）",
          not pg.evaluate("dragging"))
    check("收尾时同步清掉 dragging 类",
          not pg.evaluate("pet.classList.contains('dragging')"))
    check("收尾时把 dragWatch 也置空（不留悬空定时器）",
          pg.evaluate("dragWatch === null"))
    pg.mouse.up()
    pg.wait_for_timeout(80)
    # 手还按着时 buttons=1 绝不能被误判成松手
    pb2 = pet_center()
    pg.mouse.move(pb2["x"], pb2["y"])
    pg.mouse.down()
    pg.wait_for_timeout(60)
    for _ in range(6):
        pg.evaluate("""(() => { const r = document.getElementById('pet').getBoundingClientRect();
          window.dispatchEvent(new MouseEvent('mousemove', {
            screenX: r.x + 20, screenY: r.y + 5, clientX: 20, clientY: 5,
            buttons: 1, bubbles: true })); })()""")
        pg.wait_for_timeout(60)
    check("按住不动时 buttons=1 的移动不误判脱手", pg.evaluate("dragging"))
    pg.mouse.up()
    pg.wait_for_timeout(80)
    # 按住停 1.2 秒再继续拖（旧 700ms 阈值会在这 1.2 秒里把手势掐死）。
    # 自成一段：每次手势都重新按下、重新取中心，不复用上一段的手感 ——
    # 预览模式没有窗口可挪，拖的是 #pet 自己，串着用会越拖越远。
    check("测试前提：看门狗阈值已放宽到 2500ms",
          pg.evaluate("DRAG_IDLE_MS") == 2500, str(pg.evaluate("DRAG_IDLE_MS")))
    pb4 = pet_center()
    pg.mouse.move(pb4["x"], pb4["y"])
    pg.mouse.down()
    pg.wait_for_timeout(1200)
    check("按住 1.2s 不停手（旧阈值会在 700ms 误判脱手）", pg.evaluate("dragging"))
    x1 = pg.evaluate("document.getElementById('pet').getBoundingClientRect().x")
    pg.mouse.move(pb4["x"] + 120, pb4["y"], steps=6)
    pg.wait_for_timeout(200)
    drift = pg.evaluate("document.getElementById('pet').getBoundingClientRect().x") - x1
    check("停顿之后继续拖，窗口跟手（旧实测位移 0）", abs(drift) >= 40,
          "%.1fpx" % drift)
    pg.mouse.up()
    pg.wait_for_timeout(80)
    # 这条专防 Gemini 那个 `moved > 6` 门槛：位移没超过 6px 时它的判据永不触发，
    # 于是"抖一下就把鼠标移出窗口松开"会变成永久粘着（实测 dragging 停在 True，
    # 松手后窗口还跟着鼠标跑）。我们的看门狗不看位移，所以照样收尾。
    pb3 = pet_center()
    pg.mouse.move(pb3["x"], pb3["y"])
    pg.mouse.down()
    pg.mouse.move(pb3["x"] + 1, pb3["y"] + 1)
    pg.wait_for_timeout(60)
    check("测试前提：这一下位移不超过 6px（正好落在它门槛的另一侧）",
          pg.evaluate("moved") <= 6, "moved=%s" % pg.evaluate("Math.round(moved)"))
    check("测试前提：此刻还在拖拽中", pg.evaluate("dragging"))
    pg.wait_for_timeout(2700)
    check("没有位移门槛：小幅抖动后停手，看门狗照样收尾",
          not pg.evaluate("dragging"))
    pg.mouse.up()
    # 收尾后把她放回原位：后面"贴边弹菜单"那段要在她身上点右键。
    pet_center()
    pg.wait_for_timeout(120)
    check("测试前提：拖完把立绘复位（后面还要在它身上点右键）",
          pg.evaluate("document.getElementById('pet').getBoundingClientRect().right")
          <= 341, "right=%s" % pg.evaluate(
              "Math.round(document.getElementById('pet').getBoundingClientRect().right)"))


    # ---- 贴边元素不许被透明窗口裁掉（Gemini #2） ----
    # 右键菜单：真实尺寸 272px 高（Gemini 估的 245 偏小），在 480 高的窗口里
    # 贴着立绘右下角弹出时，不夹取就会露出窗口外 —— 那里既看不见也点不到。
    # 必须点在 #pet 上（菜单只挂在立绘的 contextmenu 上），
    # 所以取立绘包围盒的右下角，而不是窗口的右下角。
    pet_box = pg.evaluate("""(()=>{const r=document.getElementById('pet')
        .getBoundingClientRect();
        return {x:Math.round(r.right)-4, y:Math.round(r.bottom)-4};})()""")
    # 上面几步若把面板打开了盖住立绘 —— 不先关掉，右键点到的就不是 #pet
    if pg.is_visible("#panel") or pg.is_visible("#wardrobe") or pg.is_visible("#researchPanel"):
        pg.keyboard.press("Escape")
        pg.wait_for_timeout(250)
    pg.evaluate("document.getElementById('menu').classList.add('hidden')")
    pg.mouse.click(pet_box["x"], pet_box["y"], button="right")
    pg.wait_for_timeout(200)
    mrect = pg.evaluate("""(()=>{const m=document.getElementById('menu');
        const r=m.getBoundingClientRect();
        return {hidden:m.classList.contains('hidden'),
                top:r.top,bottom:r.bottom,left:r.left,right:r.right,
                h:r.height,vh:innerHeight,vw:innerWidth};})()""")
    check("极端贴边也能弹出菜单（不是靠运气）", not mrect["hidden"])
    # 8 项菜单跨平台布局契约 (C-08 审计收口)：
    # #menu padding: 4px*2 = 8px; 8 个菜单项各 padding: 7px*2 = 14px，font-size: 12.5px。
    # 字体行高 (line-height: normal) 因系统字体引擎而异：
    # - Windows (Segoe UI / 微软雅黑): line-height ≈ 16.5px -> 单项高 ≈ 30.5px -> 8 项总高 ≈ 252px
    # - Linux Headless CI (DejaVu/FreeSans): line-height ≈ 19.6px -> 单项高 ≈ 33.6px -> 8 项总高 ≈ 277px
    # v0.9.5 新增「实验观测/复盘」使菜单项由 8 项扩充至 9 项，合法渲染区间严格界定为 [260px, 315px]，拒绝无界放宽
    # v1.0 菜单瘦身（放大/缩小退役→滚轮接管）：9 项 → 7 项，区间同步演进（实测 7 项 ≈ 218px）
    # v1.0 菜单退役「记录」= 7 项（梦境归入个体观测大分区，不占菜单）
    # v1.8-b 新增「看看这个…」（屏幕视觉探针）= 7 项 → 8 项，实测 8 项 ≈ 250px
    # v2.2.3 将「体型」改由悬停滚轮切换（不再占菜单项）：9 项 → 8 项，回到 [231px, 281px]
    # Batch 4 重排为 5 行两列网格（2+1+2+2+1，12px/1.35 + padding 5px + gap 4px），跨平台实算约 168–178px，契约同步演进为 [150px, 198px]
    check("8 项菜单高度符合跨平台 5 行两列网格布局契约 [150px, 198px]",
          150 <= mrect["h"] <= 198, "h=%s" % round(mrect["h"]))
    check("菜单下沿不出窗口", mrect["bottom"] <= mrect["vh"] + 1,
          "bottom=%s vh=%s" % (round(mrect["bottom"]), mrect["vh"]))
    check("菜单右沿不出窗口", mrect["right"] <= mrect["vw"] + 1,
          "right=%s vw=%s" % (round(mrect["right"]), mrect["vw"]))
    check("菜单上沿也不出窗口", mrect["top"] >= -1, "top=%s" % round(mrect["top"]))
    pg.evaluate("document.getElementById('menu').classList.add('hidden')")

    # 长回复气泡：必须整块落在立绘上方、窗口之内（64px 萌版立绘释放更多空间，文本相应加长测裁切）
    long_text = "这是很长的一条回复。" * 40
    pg.evaluate("t => render(t, false)", long_text)
    pg.wait_for_timeout(150)
    brec = pg.evaluate("""(()=>{const el=document.getElementById('bubble');
        const r=el.getBoundingClientRect(), f=document.getElementById('figure');
        const fr=f.getBoundingClientRect();
        return {top:r.top,bottom:r.bottom,vh:innerHeight,figTop:fr.top,
                max:getComputedStyle(document.documentElement).getPropertyValue('--bubble-max'),
                scrollH:el.scrollHeight};})()""")
    check("长回复被夹在窗口内（顶边不出上沿）", brec["top"] >= -1,
          "top=%s max=%s" % (round(brec["top"]), brec["max"]))
    check("长回复不压到立绘头上", brec["bottom"] <= brec["figTop"] + 1,
          "bottom=%s figTop=%s" % (round(brec["bottom"]), round(brec["figTop"])))
    check("内容确实超出而被裁（说明裁剪在起作用，不是文本变短）",
          brec["scrollH"] > float(brec["max"].strip('px ')),
          "scrollH=%s" % brec["scrollH"])
    shown = pg.text_content("#bubble") or ""
    check("裁掉的是开头、保留的是结尾（最新那句必须在）",
          shown.endswith("这是很长的一条回复。"), repr(shown[-16:]))

    # 回归：--bubble-max 必须跟着窗口尺寸双向走。
    # 旧写法是 if (room > 40) 才写属性，缩到没空间时留着大窗口的旧值；
    # 而且这一版还顺带证明了它不是"只减不加"的一次性写死。
    # 基准值用上面 480 高时实测的 brec["max"]，不写死数字（改安全边距时不用回来改测试）。
    max480 = float(brec["max"].strip('px '))
    pg.set_viewport_size({"width": 340, "height": 420})
    pg.wait_for_timeout(300)
    brec2 = pg.evaluate("""(()=>{const el=document.getElementById('bubble');
        const r=el.getBoundingClientRect();
        return {top:r.top,max:getComputedStyle(document.documentElement)
                 .getPropertyValue('--bubble-max')};})()""")
    max420 = float(brec2["max"].strip('px '))
    check("窗口变小后气泡上限跟着变小", max420 < max480,
          "420:max=%s 480:max=%s" % (round(max420), round(max480)))
    check("窗口变小后气泡仍在窗口内", brec2["top"] >= -1, "top=%s" % round(brec2["top"]))
    pg.set_viewport_size({"width": 340, "height": 480})
    pg.wait_for_timeout(300)
    brec3 = pg.evaluate("getComputedStyle(document.documentElement).getPropertyValue('--bubble-max')")
    check("窗口放大回去气泡上限也放回（不是一次性写死）",
          abs(float(brec3.strip('px ')) - max480) < 1,
          "max=%s want=%s" % (round(float(brec3.strip('px '))), round(max480)))
    pg.evaluate("document.getElementById('bubble').classList.add('hidden')")
    pg.wait_for_timeout(100)
    pg.evaluate("document.getElementById('bubble').classList.remove('hidden')")

    # ---- 换装图层异步加载完之后必须重算气泡上限（Gemini #3） ----
    # fitBubble 按 figure.offsetHeight 推剩余空间，而兜底单图（1015x1171）
    # 与图层画布（760x1000）宽高比不同：实测同一 210px 宽下 242 -> 276。
    # 关键是这**不是闪一下**：Electron 窗口启动后根本不发 resize，
    # 所以旧写法是启动即中、一直错到用户下次手动缩放为止。
    h_fallback = pg.evaluate("document.getElementById('figure').offsetHeight")
    pg.evaluate("t => render(t, false)", "这是很长的一条回复。" * 40)
    pg.wait_for_timeout(120)
    lay = pg.evaluate("""async ()=>{
        const f=document.getElementById('figure');
        const el=document.getElementById('bubble');
        const snap=()=>({h:f.offsetHeight,
          max:getComputedStyle(document.documentElement).getPropertyValue('--bubble-max'),
          ch:el.clientHeight, sh:el.scrollHeight, top:el.getBoundingClientRect().top});
        const before=snap();
        // 160x200 像素资产规整化后图层与单图高宽比一致；注入测试级样式差模拟图层高度变化，测试 fitBubble 动态重算
        const style = document.createElement('style');
        style.id = 'test-layer-delta';
        style.textContent = '#figure.layered #layers .layer.base { height: 234px !important; }';
        document.head.appendChild(style);
        applyLayers([{src:'assets/character/dresses/gothic_black_01.png',z:30},
                     {src:'assets/character/hair/silver_wavy_01.png',z:10}]);
        // 等 Promise.all 落地（含 .then 里的重算）
        for(let i=0;i<40 && !f.classList.contains('layered');i++)
          await new Promise(r=>setTimeout(r,25));
        await new Promise(r=>setTimeout(r,80));
        return {before, after:snap(), vh:innerHeight,
                layered:f.classList.contains('layered')};
    }""")
    b0, a0 = lay["before"], lay["after"]
    check("测试前提：图层加载确实改变了立绘高度（否则这条测不到东西）",
          b0["h"] != a0["h"], "%s -> %s" % (b0["h"], a0["h"]))
    check("立绘高度与兜底实测一致，且图层态更高（242 -> 276 量级）",
          b0["h"] == h_fallback and a0["h"] > b0["h"],
          "%s -> %s" % (b0["h"], a0["h"]))
    mb0 = float(b0["max"].strip('px '))
    mb1 = float(a0["max"].strip('px '))
    check("图层加载完成后 --bubble-max 跟着重算（旧写法留着立绘 242 时算的旧值）",
          abs((mb0 - mb1) - (a0["h"] - b0["h"])) <= 1,
          "max %s->%s 高度 %s->%s" % (round(mb0), round(mb1), b0["h"], a0["h"]))
    check("重算后的上限变小了（立绘更高，可用空间更少）", mb1 < mb0,
          "%s -> %s" % (round(mb0), round(mb1)))
    check("加载完成后长回复气泡顶边仍在窗口内", a0["top"] >= -1,
          "top=%s" % round(a0["top"]))
    # 「只改属性」是不够的：已经上屏的那条长回复必须按新上限重新裁一次。
    # 实测气泡实际渲染高度贴着上限走，且确实比加载前矮了一档。
    check("已经上屏的长回复按新上限重裁（实际高度跟着变小，不是只写属性）",
          abs(a0["ch"] - mb1) <= 2 and a0["ch"] < b0["ch"] - 1 and a0["sh"] > a0["ch"],
          "clientHeight %s->%s 上限=%s scrollH=%s" % (b0["ch"], a0["ch"],
                                                      round(mb1), a0["sh"]))

    # 加载失败这条路也要重算：整套回退时高度是往回缩的，方向相反、同一类问题
    fail = pg.evaluate("""async ()=>{
        const f=document.getElementById('figure');
        const el=document.getElementById('bubble');
        const b0={h:f.offsetHeight,
          max:getComputedStyle(document.documentElement).getPropertyValue('--bubble-max')};
        applyLayers([{src:'assets/character/不存在的图_9999.png',z:30}]);
        for(let i=0;i<40 && f.classList.contains('layered');i++)
          await new Promise(r=>setTimeout(r,25));
        await new Promise(r=>setTimeout(r,120));
        const res = {b0, h1:f.offsetHeight, layered:f.classList.contains('layered'),
          max1:getComputedStyle(document.documentElement).getPropertyValue('--bubble-max'),
          top:el.getBoundingClientRect().top};
        const st = document.getElementById('test-layer-delta');
        if (st) st.remove();
        return res;
    }""")
    check("图片缺失回退单图时也重算（旧值不会留在更大的立绘上）",
          fail["h1"] == h_fallback and abs(
              float(fail["max1"].strip('px ')) - float(fail["b0"]["max"].strip('px '))
              - (fail["b0"]["h"] - fail["h1"])) <= 1,
          "h %s->%s max %s->%s" % (fail["b0"]["h"], fail["h1"],
                                   fail["b0"]["max"].strip(), fail["max1"].strip()))
    check("回退后气泡仍在窗口内", fail["top"] >= -1, "top=%s" % round(fail["top"]))
    pg.evaluate("document.getElementById('bubble').classList.add('hidden')")
    pg.wait_for_timeout(80)

    # ---- 拖到窗口外松手：桌宠不许粘在鼠标上（Gemini #4） ----
    # 真实成因是光标离开操作系统窗口后渲染进程再也收不到 mouseup，
    # setPointerCapture 修不了它（窗口外的输入属于别的程序）。
    # 兜底有四层，这里验最关键的两层：看门狗 + blur。
    pg.evaluate("document.getElementById('menu').classList.add('hidden')")
    pb = pg.evaluate("""(()=>{const r=document.getElementById('pet').getBoundingClientRect();
        return {x:Math.round(r.left+r.width/2), y:Math.round(r.top+40)};})()""")
    pos0 = pg.evaluate("getComputedStyle(document.getElementById('pet')).left")
    pg.mouse.move(pb["x"], pb["y"])
    pg.mouse.down()
    pg.wait_for_timeout(60)
    pg.mouse.move(pb["x"] + 40, pb["y"] + 10, steps=5)
    pg.wait_for_timeout(60)
    check("按住并移动时进入拖拽态",
          pg.evaluate("document.getElementById('pet').classList.contains('dragging')"))
    pos_drag = pg.evaluate("getComputedStyle(document.getElementById('pet')).left")
    check("预览模式（无 bridge）拖拽确实挪了位置", pos_drag != pos0,
          "%s -> %s" % (pos0, pos_drag))
    # 故意不发 mouseup —— 模拟在窗外松手。
    # 注意这里必须先"晃一下带 buttons=0 的 mousemove"以外的路径：本段测的是
    # 第 4 层兜底（松手后鼠标再也没动过），所以停手时间要跨过新的 2500ms。
    pg.wait_for_timeout(2700)
    check("没有 mouseup 且鼠标不再移动时，看门狗自动收尾（不粘住）",
          not pg.evaluate("document.getElementById('pet').classList.contains('dragging')"))
    pos_after = pg.evaluate("getComputedStyle(document.getElementById('pet')).left")
    pg.mouse.move(pb["x"] + 120, pb["y"] + 80, steps=5)   # 松手后鼠标继续动
    pg.wait_for_timeout(150)
    check("收尾后继续动鼠标不再带着桌宠跑",
          pg.evaluate("getComputedStyle(document.getElementById('pet')).left") == pos_after,
          "%s vs %s" % (pos_after,
                        pg.evaluate("getComputedStyle(document.getElementById('pet')).left")))
    pg.mouse.up()
    pg.wait_for_timeout(60)
    # 第二层兜底：窗口失焦
    pg.mouse.move(pb["x"], pb["y"])
    pg.mouse.down()
    pg.wait_for_timeout(60)
    pg.mouse.move(pb["x"] + 20, pb["y"], steps=3)
    pg.evaluate("window.dispatchEvent(new Event('blur'))")
    pg.wait_for_timeout(60)
    check("窗口 blur 也立刻收尾",
          not pg.evaluate("document.getElementById('pet').classList.contains('dragging')"))
    pg.mouse.up()
    # 正常路径别被兜底弄坏：按 -> 动 -> 松
    pg.mouse.move(pb["x"], pb["y"])
    pg.mouse.down()
    pg.mouse.move(pb["x"] - 30, pb["y"] + 5, steps=4)
    pg.wait_for_timeout(60)
    pg.mouse.up()
    pg.wait_for_timeout(60)
    check("正常 mouseup 仍即时收尾（兜底没把拖拽弄钝）",
          not pg.evaluate("document.getElementById('pet').classList.contains('dragging')"))

    # ---- 立绘尺寸唯一权威 = 显式缩放指令（v1.0 实机反馈：「越拖越大」的根治）----
    # 旧契约「立绘随 innerWidth × 210/340 跟随」正是病根：对话视窗拓宽（340→440）
    # 与 DWM 贴边抖动都会被误当缩放指令，把她的体型逐次撑大固化。
    # 新契约（v1.0 缩放退役后）：体型恒定 PET_BASE_W，无缩放档 —— 窗口怎么变，她都纹丝不动。
    base_pet_w = pg.evaluate("Math.round(document.getElementById('pet').getBoundingClientRect().width)")
    for w, h in ((391, 552), (552, 779), (760, 1073), (200, 282)):
        pg.set_viewport_size({"width": w, "height": h})
        pg.wait_for_timeout(200)
        got = pg.evaluate("Math.round(document.getElementById('pet').getBoundingClientRect().width)")
        check("窗口 %s 宽时立绘体型纹丝不动（体型恒定不变式·缩放已退役）" % w,
              abs(got - base_pet_w) <= 1, "got=%s base=%s" % (got, base_pet_w))
    pg.set_viewport_size({"width": 340, "height": 480})
    pg.wait_for_timeout(200)

    pg.screenshot(path=_get_screenshot_path("pw_final.png"))
    # ---- 流式半截标记必须逐帧藏住（Gemini #2：瞬态正则字符集不含 _ 和数字） ----
    # 以前只在"闭合之后"测（见上面「状态标记不会显示在气泡里」），
    # 而缺陷正好发生在闭合之前那几帧：模型吐到 [wear:gothic_ 时旧正则只允许
    # 字母，判定失败，半截标记会闪到屏幕上。这里逐帧调 stripState 看每一帧。
    # id 集合从真实数据层取（不硬编码），衣柜加新品时这条自动覆盖到。
    REAL_IDS = __import__("subprocess").run(
        ["node", "-e",
         "const{CATALOG,PRESETS}=require('./src/wardrobe.js');"
         "console.log(JSON.stringify([...Object.keys(CATALOG),...Object.keys(PRESETS)]))"],
        capture_output=True, text=True,
        cwd=os.path.dirname(os.path.dirname(os.path.abspath(__file__)))).stdout
    real_ids = __import__("json").loads(REAL_IDS)
    check("测试前提：从数据层取到的 id 里含带下划线和数字的单品",
          len(real_ids) > 0 and any("_0" in i for i in real_ids), "n=%s" % len(real_ids))
    pg.evaluate("ids => setKnownWear(ids)", real_ids)
    STREAM = "好呀那我换这件[wear:gothic_black_01][state:happy]"
    # 第二参 partial = "还在吐字"。逐帧模拟流式时必须传 true：
    # 半截标记靠的就是这个开关才藏；页面本身没在流式，默认值是 false。
    frames = pg.evaluate("""(full)=>{
        const out=[];
        for(let n=1;n<=full.length;n++)
          out.push({n, raw: full.slice(0,n), shown: stripState(full.slice(0,n), true)});
        return out;
    }""", STREAM)
    # 判据用最严的一种：**任何一帧**屏上都不许出现 [wear / [state，
    # 不管 raw 闭没闭合。未闭合时靠瞬态遮蔽，闭合后靠循环剥离，
    # 两头都封住才是"用户永远看不到它"这句话的意思。
    # （第一版这里用"raw 未闭合"过滤，是因为当时的实现真会在
    #  [state: 那几帧把已经闭合的 wear 标记重新露出来 —— 过滤条件
    #   是为了绕开那个 bug 写的，等于把缺陷藏进了判据里。改成最严判据
    #   后它必须为 0，这个 bug 才被重新暴露并修掉。）
    leaked = [f for f in frames
              if "[wear" in f["shown"] or "[state" in f["shown"]]
    check("半截 [wear:gothic_black_01 的每一帧都不外泄（含 _ 与数字）",
          not [f for f in leaked if "[wear" in f["shown"]],
          "泄漏 %d 帧：%s" % (len([f for f in leaked if "[wear" in f["shown"]]),
                              [f["shown"][-16:] for f in leaked][:3]))
    check("半截 [state:happy 同样逐帧不外泄",
          not [f for f in leaked if "[state" in f["shown"]],
          "泄漏 %s 帧" % len([f for f in leaked if "[state" in f["shown"]]))
    check("逐帧判据确实扫过整条流（不是空转）",
          len(frames) == len(STREAM) and len(STREAM) > 40,
          "帧 %s / 全文 %s 字" % (len(frames), len(STREAM)))
    check("全部吐完后正文干净（两个标记都剥掉）",
          frames[-1]["shown"] == "好呀那我换这件", repr(frames[-1]["shown"]))
    # 反向：藏过头=吞字，比闪一下更糟。未知 id 后端不剥，前端也不能吞。
    # 每条都测两个时刻：partial=true 是"还在吐字"，false 是"流已经结束了"。
    # 截断的那条不能硬编码 id：衣柜里没有 'maid_dress_0' 这种半截前缀时，
    # "吐字途中会被藏"这个前提就不成立，收尾判据会变成空转。
    # 所以从真实 id 里现挑一个带 _ 和数字的，砍掉尾巴两个字符当输入。
    trunc_id = next(i for i in real_ids if "_" in i and any(c.isdigit() for c in i))
    TRUNC = "这件[wear:" + trunc_id[:-2]
    keep = pg.evaluate("""(T)=>{
        return T.map(s => [s, stripState(s, true), stripState(s, false)]);
      }""", ['这个 [wear:maid_dress_01 我不认识',
             '数组写法 [1, 2, 3] 要留着',
             '话说一半 [state:aw',
             '可能要 happy [state:ha',
             '引用一下 [state:happy] 这种标记',
             TRUNC])
    check("陌生 id 未闭合时不藏（与后端「未知值不剥离」同向）",
          keep[0][1] == keep[0][0], repr(keep[0][1]))
    check("正文里的普通方括号不受影响", "[1, 2, 3]" in keep[1][1], repr(keep[1][1]))
    check("长成不了合法值的半截不藏（不吞正文）", keep[2][1] == keep[2][0],
          repr(keep[2][1]))
    check("吐字途中，还可能长成合法词的半截要藏", keep[3][1] == "可能要 happy ", repr(keep[3][1]))
    check("正文中间被引用的完整标记不误伤", "[state:happy]" in keep[4][1], repr(keep[4][1]))
    # 收尾这一帧最要紧：流已经停了，半截标记再也长不成合法标记，
    # 后端此时也不会剥它（parseWear 要 ] 闭合）。这时候还藏就是
    # "屏幕上没有、历史里有" —— 与我否掉「放宽字符集」的理由同一条。
    # 真实成因不稀有：max_tokens 截断、用户点停止都会停在半截上。
    check("收尾后 [state:ha 不再被藏（后端也不会剥它）", keep[3][2] == keep[3][0],
          repr(keep[3][2]))
    check("收尾后半截真 id 不被吞（max_tokens 截断那一类）", keep[5][2] == keep[5][0],
          repr(keep[5][2]))
    check("测试前提：吐字途中这条确实会被藏（否则上一条判据是空转）",
          keep[5][1] != keep[5][0], repr(keep[5][1]))
    # 预览模式没有 bridge，knownWear 为空 —— 此时任何半截 wear 都不该被藏，
    # 因为后端也不会剥它（两边必须剥同一批）。
    pg.evaluate("setKnownWear([])")
    blank = pg.evaluate("stripState('好[wear:gothic_black_01', true)")
    check("knownWear 为空时不藏半截 wear（前后端剥同一批）",
          blank == '好[wear:gothic_black_01', repr(blank))
    pg.evaluate("setKnownWear(%s)" % __import__("json").dumps(real_ids))


    # =====================================================================
    # 方案二封关（v1.0 笔 4）：独立对话窗契约（15 项）
    # 对话迁独立系统窗口（chat.html）：关闭=隐藏不销毁、单一事实源对账、
    # synthetic 反冒充、零伪造时间、失败如实不假装换好。
    # =====================================================================
    pg3.reload()
    pg3.wait_for_timeout(500)

    # ---- A 组：对话窗基础契约（5 项）----
    check("A1 对话窗加载即拉取单一事实源（chatHistory 被调用）",
          pg3.evaluate("window.__calls.some(c => c[0]==='chatHistory')"))
    check("A2 初始历史渲染完整（含 synthetic 与跨窗口条目）",
          pg3.evaluate("document.querySelectorAll('#chatList .b-row').length") == 3)
    check("A3 输入区可用（独立窗自成一体）",
          pg3.is_visible("#input") and pg3.is_visible("#send"))
    check("A4 独立窗无主窗杂物（不承载立绘/面板）",
          pg3.evaluate("document.querySelector('#pet') === null && document.querySelector('#panel') === null"))
    check("A5 对话窗加载全程零 JS 报错", not errs3, "; ".join(errs3[:2]))

    # ---- B 组：发送与关闭语义（7 项）----
    pg3.fill("#input", "你好呀")
    pg3.keyboard.press("Enter")
    pg3.wait_for_timeout(400)
    check("B1 发送即时上屏（Optimistic 用户气泡）",
          pg3.evaluate("[...document.querySelectorAll('#chatList .b-user')].some(r => r.textContent.includes('你好呀'))"))
    check("B2 权威对账收口（无临时态、助手回复落定）",
          pg3.evaluate("document.querySelectorAll('#chatList .b-streaming').length") == 0
          and pg3.evaluate("[...document.querySelectorAll('#chatList .b-text')].some(e => e.textContent.includes('逐字回复'))"))
    check("B3 对话生命周期同步给主窗（chatBusy 起止成对）",
          pg3.evaluate("window.__calls.filter(c => c[0]==='chatBusy').length") >= 2)
    pg3.fill("#input", "boom")
    pg3.keyboard.press("Enter")
    pg3.wait_for_timeout(400)
    check("B4 发送失败如实报错（.b-error，绝不假装换好）",
          pg3.evaluate("document.querySelectorAll('#chatList .b-error').length") == 1
          and pg3.evaluate("[...document.querySelectorAll('#chatList .b-error')].some(e => e.textContent.includes('没送出去'))"))
    pg3.fill("#input", "再试一次")
    pg3.keyboard.press("Enter")
    pg3.wait_for_timeout(400)
    check("B5 失败后重发成功（错误提示被对账清掉）",
          pg3.evaluate("document.querySelectorAll('#chatList .b-error').length") == 0)
    pg3.keyboard.press("Escape")
    pg3.wait_for_timeout(150)
    pg3.mouse.click(200, 300, button="right")
    pg3.wait_for_timeout(150)
    check("B6 双通道关闭语义（ESC / 右键）都走 chatWindowClose",
          pg3.evaluate("window.__calls.filter(c => c[0]==='chatWindowClose').length") >= 2)
    pg3.dblclick("#chatHead")
    pg3.wait_for_timeout(150)
    check("B7 双击标题栏回她身边（chatWindowHome）",
          pg3.evaluate("window.__calls.some(c => c[0]==='chatWindowHome')"))

    # ---- C 组：数据层渲染契约（3 项）----
    check("C1 synthetic 渲染为居中 note（剥前缀、绝不冒充用户气泡）",
          pg3.evaluate("() => { const rows = [...document.querySelectorAll('#chatList .b-row')]; const note = rows.find(r => r.classList.contains('b-note')); return !!note && note.textContent.includes('用户戳了你') && !note.textContent.includes('[自主感知触发]'); }"))
    check("C2 时间严格条件渲染（t 缺失省略时间 DOM）",
          pg3.evaluate("() => { const rows = [...document.querySelectorAll('#chatList .b-row')]; const note = rows.find(r => r.classList.contains('b-note')); return !!note && !note.querySelector('.b-ts'); }"))
    check("C3 bridge→非 bridge 边界渲染窗口分界线",
          pg3.evaluate("() => document.querySelectorAll('#chatList .win-divider').length === 1"))
    pg3.close()
    pg.wait_for_timeout(100)


    pg.screenshot(path=_get_screenshot_path("pw_final.png"))
    check("收尾仍无 JS 报错", not errs, "; ".join(errs[:3]))
    b.close()

print("\n" + ("%d 项失败" % len(fails) if fails else "全部通过"))
