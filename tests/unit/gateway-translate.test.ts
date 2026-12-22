import { describe, expect, it } from "vitest";
import {
  anthropicToChatRequest,
  chatResponseToAnthropic,
  normalizeAnthropicRequest,
} from "../../src/gateway/translate/translate.mjs";

describe("gateway translation helpers", () => {
  it("normalizes invalid message roles into system and merges same-role messages", () => {
    const normalized = normalizeAnthropicRequest({
      model: "claude-sonnet-4-5",
      system: "base",
      messages: [
        { role: "developer", content: "developer rule" },
        { role: "user", content: "one" },
        { role: "user", content: "two" },
        { role: "assistant", content: "ok" },
        { role: "system", content: "late system" },
      ],
    });
    expect(normalized.messages).toEqual([
      {
        role: "user",
        content: [
          { type: "text", text: "one" },
          { type: "text", text: "two" },
        ],
      },
      { role: "assistant", content: "ok" },
    ]);
    expect(normalized.system).toEqual([
      { type: "text", text: "base" },
      { type: "text", text: "developer rule" },
      { type: "text", text: "late system" },
    ]);
  });

  it("converts Anthropic messages, tools, tool results and images to chat completions", () => {
    const body = anthropicToChatRequest(
      {
        model: "claude-sonnet-4-5",
        system: "You are helpful.",
        max_tokens: 512,
        temperature: 0.2,
        stream: true,
        tools: [
          {
            name: "read_file",
            description: "Read a file",
            input_schema: { type: "object", properties: { path: { type: "string" } } },
          },
        ],
        tool_choice: { type: "tool", name: "read_file" },
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "look" },
              {
                type: "image",
                source: { type: "base64", media_type: "image/png", data: "AAAA" },
              },
            ],
          },
          {
            role: "assistant",
            content: [
              { type: "text", text: "checking" },
              { type: "tool_use", id: "tool_1", name: "read_file", input: { path: "a.txt" } },
            ],
          },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "tool_1", content: "hello" }],
          },
        ],
      },
      "deepseek-v4-pro",
      { vision: true },
    ) as { model: string; messages: any[]; tools: any[]; tool_choice: any; stream_options: any };

    expect(body.model).toBe("deepseek-v4-pro");
    expect(body.messages[0]).toEqual({ role: "system", content: "You are helpful." });
    expect(body.messages[1]).toEqual({
      role: "user",
      content: [
        { type: "text", text: "look" },
        {
          type: "image_url",
          image_url: { url: "data:image/png;base64,AAAA" },
        },
      ],
    });
    expect(body.messages[2]).toMatchObject({
      role: "assistant",
      content: "checking",
      tool_calls: [
        {
          id: "tool_1",
          type: "function",
          function: { name: "read_file", arguments: JSON.stringify({ path: "a.txt" }) },
        },
      ],
    });
    expect(body.messages[3]).toEqual({
      role: "tool",
      tool_call_id: "tool_1",
      content: "hello",
    });
    expect(body.tools[0].function.name).toBe("read_file");
    expect(body.tool_choice).toEqual({ type: "function", function: { name: "read_file" } });
    expect(body.stream_options).toEqual({ include_usage: true });
  });

  it("replaces images with a placeholder only when vision is explicitly disabled", () => {
    const payload = {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "look" },
            {
              type: "image",
              source: { type: "base64", media_type: "image/png", data: "AAAA" },
            },
          ],
        },
      ],
    };
    const disabled = anthropicToChatRequest(payload, "text-model", { vision: false }) as any;
    expect(JSON.stringify(disabled.messages)).toContain("[image omitted");
    expect(JSON.stringify(disabled.messages)).not.toContain("image_url");

    const allowed = anthropicToChatRequest(payload, "unknown-model", { vision: true }) as any;
    expect(JSON.stringify(allowed.messages)).toContain("image_url");
  });

  it("converts chat responses, reasoning and tool calls back to Anthropic", () => {
    const result = chatResponseToAnthropic(
      {
        id: "chatcmpl-1",
        model: "gpt-real",
        choices: [
          {
            finish_reason: "tool_calls",
            message: {
              role: "assistant",
              reasoning_content: "I should call the tool.",
              content: "Let me check.",
              tool_calls: [
                {
                  id: "call_1",
                  type: "function",
                  function: { name: "lookup", arguments: "{\"q\":\"x\"}" },
                },
              ],
            },
          },
        ],
        usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
      },
      { model: "claude-sonnet-5-5" },
    ) as any;

    expect(result.type).toBe("message");
    expect(result.role).toBe("assistant");
    expect(result.model).toBe("claude-sonnet-5-5");
    expect(result.content).toEqual([
      { type: "thinking", thinking: "I should call the tool.", signature: "" },
      { type: "text", text: "Let me check." },
      { type: "tool_use", id: "call_1", name: "lookup", input: { q: "x" } },
    ]);
    expect(result.stop_reason).toBe("tool_use");
    expect(result.usage).toEqual({ input_tokens: 12, output_tokens: 7 });
  });
});
