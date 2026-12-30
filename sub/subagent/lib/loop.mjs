/*! WhaleLife「子代理」子插件 · 独立上下文的模型工具循环（纯 JS，依赖可注入，离线可测）。
 * SPDX-License-Identifier: AGPL-3.0-only
 */
import { DEFAULT_SYSTEM_PROMPT } from "./config.mjs";
import { summarize, truncateBytes } from "./store.mjs";

/** 把内置默认提示词的占位符换成这次的真实模式与根目录。 */
export function buildSystemPrompt(template, { mode, roots }) {
  const base = (typeof template === "string" && template.trim()) ? template : DEFAULT_SYSTEM_PROMPT;
  const modeText = mode === "workspace-write" ? "可写（workspace-write）" : "只读（read-only）";
  const rootsText = roots && roots.length ? roots.join("、") : "（上级没有额外限制，由「手」插件的 roots 决定）";
  return base.replaceAll("{mode}", modeText).replaceAll("{roots}", rootsText);
}

function usageOf(reply) {
  const u = reply?.usage || {};
  const cached = Number(u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0) || 0;
  const prompt = Number(u.prompt_tokens ?? 0) || 0;
  const completion = Number(u.completion_tokens ?? 0) || 0;
  const total = Number(u.total_tokens ?? prompt + completion) || 0;
  return { prompt, completion, total, cached };
}

/**
 * 跑一次子代理循环。
 * @param {object} p
 * @param {(opts:object)=>Promise<any>} p.chat     注入的模型调用（ctx.llm.chat）
 * @param {Array} p.toolDefs                       ModelTool[]，只含本次允许的工具
 * @param {(name:string,args:object)=>Promise<{ok:boolean,result:any}>} p.callTool
 * @param {(ev:object)=>void} [p.onEvent]          过程事件回调（页面轨迹用）
 * @param {AbortSignal} [p.signal]
 */
export async function runLoop({ chat, toolDefs = [], callTool, task, systemPrompt, model, maxSteps = 12,
  maxOutputBytes = 16000, deadline = 0, signal, onEvent = () => {}, maxIdenticalCalls = 3,
  messages: initialMessages = null, onMessages = null }) {
  const t0 = Date.now();
  const left = () => (deadline ? Math.max(0, deadline - Date.now()) : Infinity);
  const emit = (ev) => { try { onEvent({ at: Date.now(), ...ev }); } catch { /* 回调失败不影响主流程 */ } };
  const usage = { prompt: 0, completion: 0, total: 0, cached: 0 };
  const resuming = Array.isArray(initialMessages) && initialMessages.length > 0;
  /** 对话开头永远是本次现算的 system 提示：
   *  续跑时会沿用上次那条 system 的位置（保持它在最前面），但内容换成这次的——
   *  模式从只读改成 workspace-write、允许根目录变了，提示里必须跟着变，否则模型还以为自己只读。 */
  const withSystem = (list) => {
    const rest = [];
    for (const m of list) {
      if (m && m.role === "system") continue;   // 旧 system 一律丢掉，用下面这条
      rest.push({ ...m });
    }
    return [{ role: "system", content: systemPrompt }, ...rest];
  };
  const messages = resuming
    ? withSystem(initialMessages)
    : [{ role: "system", content: systemPrompt }, { role: "user", content: task }];
  if (resuming) {
    // 续跑时这次说的一句新话，接在旧对话后面当新的 user 消息；task 空就只接着上次的往下走
    if (String(task || "").trim()) messages.push({ role: "user", content: task });
    // task 空、而旧对话结尾是 assistant 的话，直接拿 assistant 结尾去调模型有的服务端会拒；
    // 补一句「接着干」当 user 提示（不改变语义，只是给模型一个可以接着说的入口）。
    const last = messages[messages.length - 1];
    if (!String(task || "").trim() && (!last || last.role === "assistant")) {
      messages.push({ role: "user", content: "（接着上次的活：请基于上面的上下文继续完成，或确认已经做完了。）" });
    }
  }
  /** 把当前这段对话交回宿主落盘（续跑要用）。存失败不影响主流程。 */
  const dumpMessages = async () => { try { if (onMessages) await onMessages(messages); } catch { /* 存历史失败不影响这一步 */ } };
  emit({
    type: "start", model, steps: maxSteps, tools: toolDefs.map((t) => t.function?.name).filter(Boolean),
    ...(resuming ? { resumed: initialMessages.length } : {}),
  });
  let steps = 0;
  let lastText = "";
  let truncated = false;
  const seenSignatures = new Map();
  let lastSignature = "";
  let identical = 0;

  while (steps < maxSteps) {
    if (signal?.aborted) return { ok: false, status: "cancelled", text: lastText, steps, usage, error: "已取消" };
    if (left() <= 0) return { ok: false, status: "timeout", text: lastText, steps, usage, error: `超过总超时（${Math.round((Date.now() - t0) / 1000)} 秒）` };

    const stepNo = steps + 1;
    const stepT0 = Date.now();
    let reply;
    try {
      reply = await chat({
        model,
        messages,
        ...(toolDefs.length ? { tools: toolDefs } : {}),
        max_tokens: 4000,
        signal,
      });
    } catch (error) {
      const message = String(error?.message ?? error);
      emit({ type: "step_error", step: stepNo, ms: Date.now() - stepT0, error: message.slice(0, 300) });
      await dumpMessages();
      return { ok: false, status: "failed", text: lastText, steps, usage, error: "模型调用失败：" + message };
    }
    if (signal?.aborted) return { ok: false, status: "cancelled", text: lastText, steps, usage, error: "已取消" };

    steps = stepNo;
    const u = usageOf(reply);
    usage.prompt += u.prompt; usage.completion += u.completion; usage.total += u.total; usage.cached += u.cached;
    const calls = Array.isArray(reply?.toolCalls) ? reply.toolCalls : [];
    const text = String(reply?.text ?? "");
    if (text.trim()) lastText = text.trim();
    if (reply?.finish_reason === "length") truncated = true;

    emit({
      type: "step", step: stepNo, ms: Date.now() - stepT0,
      text: summarize(text, 240),
      finish: reply?.finish_reason ?? null,
      usage: u,
      calls: calls.map((c) => ({ name: c.name, id: c.id, args: summarize(c.arguments, 200) })),
    });

    if (!calls.length) {
      if (!text.trim()) {
        await dumpMessages();
        return { ok: false, status: "failed", text: lastText, steps, usage, error: "模型返回了空内容" + (reply?.finish_reason ? `（finish_reason=${reply.finish_reason}）` : "") };
      }
      // 无工具的直接答复也要记进对话历史：不然 resume 时这段只有 user（开头那条 + 这次新加的），
      // 上一轮子代理的最终回答就丢了，续跑的模型会看到前后两条 user 挨在一起。
      messages.push({ role: "assistant", content: text.trim() });
      await dumpMessages();
      return { ok: true, status: "completed", text: text.trim(), steps, usage, truncated };
    }

    // 只执行工具清单里的工具；模型若自造名字，明确拒掉，不执行。
    const allowed = new Set(toolDefs.map((t) => t.function?.name).filter(Boolean));
    const assistantMsg = {
      role: "assistant",
      content: text || null,
      ...(typeof reply?.reasoning_content === "string" ? { reasoning_content: reply.reasoning_content } : {}),
      tool_calls: calls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })),
    };
    messages.push(assistantMsg);

    for (const call of calls) {
      if (signal?.aborted) return { ok: false, status: "cancelled", text: lastText, steps, usage, error: "已取消" };
      const cT0 = Date.now();
      let args = {};
      let argsError = "";
      try {
        const parsed = JSON.parse(call.arguments || "{}");
        args = parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      } catch (e) {
        argsError = "参数不是合法 JSON：" + String(e?.message ?? e).slice(0, 120);
      }
      const signature = call.name + "|" + JSON.stringify(args);
      if (signature === lastSignature) identical += 1; else { identical = 1; lastSignature = signature; }
      seenSignatures.set(signature, (seenSignatures.get(signature) || 0) + 1);

      let outcome;
      if (argsError) {
        outcome = { ok: false, result: argsError };
      } else if (!allowed.has(call.name)) {
        outcome = { ok: false, result: `工具 ${call.name} 不在本次允许的工具里（可用：${[...allowed].join("、") || "无"}）` };
      } else {
        try {
          outcome = await callTool(call.name, args, call);
        } catch (error) {
          outcome = { ok: false, result: String(error?.message ?? error) };
        }
      }

      const contentRaw = typeof outcome?.result === "string" ? outcome.result : JSON.stringify(outcome?.result ?? "");
      const clipped = truncateBytes(contentRaw, maxOutputBytes);
      let content = clipped.text;
      if (clipped.truncated) content = content + `\n（已截断，原文 ${clipped.bytes} 字节）`;
      emit({
        type: "tool", step: stepNo, name: call.name, ok: !!outcome?.ok, ms: Date.now() - cT0,
        args: summarize(args, 200),
        result: summarize(contentRaw, 400),
        truncated: clipped.truncated,
        bytes: clipped.bytes,
      });

      messages.push({
        role: "tool",
        tool_call_id: call.id,
        content: (outcome?.ok ? "" : "工具报错：") + content,
      });
    }

    await dumpMessages();

    if (identical >= maxIdenticalCalls) {
      emit({ type: "abort", reason: "repeated_calls", signature: summarize(lastSignature, 120) });
      return {
        ok: false, status: "aborted", text: lastText, steps, usage,
        error: `连续 ${identical} 次完全相同的工具调用（${summarize(lastSignature, 80)}），判定为没有进展，已中止`,
      };
    }
    if (!left()) {
      return { ok: false, status: "timeout", text: lastText, steps, usage, error: `超过总超时（${Math.round((Date.now() - t0) / 1000)} 秒）` };
    }
  }

  return {
    ok: false, status: "max_steps", text: lastText, steps, usage,
    error: `到步数上限（${maxSteps} 步）还没给出最终答复`,
  };
}