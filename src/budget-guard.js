/**
 * src/budget-guard.js — 最基础的请求前资源保护边界（v0.9.8 P1-4）
 *
 * 只做一件事：发送请求前判断本次最坏资源消耗是否超过 configured budget，超限 fail-closed。
 * 它不是最终 Cost Truth（Cost Strategy 属 P3），不做计价、不做账单。
 */

const HARD_MAX_ATTEMPTS_FACTOR = 4; // worst-case attempts = maxRetries+1 的宽松上界保护

/**
 * @param {object} p
 * @param {number} [p.maxTokens]           本次请求的 max_tokens
 * @param {number} [p.attempt]             当前 attempt（0 起）
 * @param {number} [p.maxRetries]          最大 retry 次数
 * @param {number} [p.budgetMaxOutputTokens] configured budget（未配置 = 不设限）
 * @returns {{ok: boolean, reason?: string, worstCase?: number, budgetMaxOutputTokens?: number}}
 */
function assertBudget({ maxTokens = 0, attempt = 0, maxRetries = 0, budgetMaxOutputTokens } = {}) {
  if (!Number.isFinite(budgetMaxOutputTokens) || budgetMaxOutputTokens <= 0) {
    return { ok: true, reason: 'NO_BUDGET_CONFIGURED' };
  }
  /* 🔴 2026-12-01 后续收口 P2-7a（P2）：配置了预算却没给 max_tokens ⇒ fail-closed。
   *
   * ## 原来的 bug（已复现）
   *   已配 `budgetMaxOutputTokens > 0`，但调用方没传 `maxTokens`（或传 0）时，
   *   下一行把它兜成 `per = 0` ⇒ `worstCase = 0` ⇒ **直接放行一个没有任何输出上限的请求**。
   *   这正是这道闸门存在的意义被绕开的地方：它只在"你告诉我上限"时才算得动，
   *   而"不告诉上限"恰恰是最该被拦住的那一种。
   *
   * ## 为什么判据放在 budgetMaxOutputTokens 检查**之后**
   *   未配置预算时（`NO_BUDGET_CONFIGURED`）本来就"不设限"，那条路径必须原样保留 ——
   *   否则会误伤所有没配预算的用户。只有在"配了预算却算不出来"时才该拒。
   *
   * ## 现有调用点是否被误伤（已逐一核对）
   *   `openai-transport.js:200` 传的是 `body && body.max_tokens`，
   *   而请求体里 `max_tokens: callOpts.maxTokens ?? 1200`（openai-compatible-adapter.js:203）
   *   —— 即**恒有值**。所以本改动只影响"真的没上限"的畸形请求。
   */
  if (!Number.isFinite(maxTokens) || maxTokens <= 0) {
    return { ok: false, reason: 'MAX_TOKENS_UNSPECIFIED', budgetMaxOutputTokens };
  }
  const per = Math.floor(maxTokens);
  const retries = Number.isFinite(maxRetries) && maxRetries > 0 ? Math.floor(maxRetries) : 0;
  const worstCase = per * (retries + 1);
  const committed = per * (Math.floor(Math.max(0, attempt)) + 1);
  if (worstCase > budgetMaxOutputTokens || committed > budgetMaxOutputTokens || retries + 1 > HARD_MAX_ATTEMPTS_FACTOR) {
    return { ok: false, reason: 'BUDGET_EXCEEDED', worstCase, budgetMaxOutputTokens };
  }
  return { ok: true, worstCase };
}

module.exports = { assertBudget };
