import type { ProviderTemplate } from "./contracts.js";

export const PROVIDER_TEMPLATES: readonly ProviderTemplate[] = [
  {
    id: "openrouter",
    label: "OpenRouter",
    name: "OpenRouter",
    protocol: "openai",
    baseUrl: "https://openrouter.ai/api/v1",
    auth: { kind: "apiKey", style: "bearer" },
    description: "OpenAI 兼容接口，模型名通常带 vendor 前缀。",
    keyRequired: true,
  },
  {
    id: "deepseek",
    label: "DeepSeek",
    name: "DeepSeek",
    protocol: "anthropic",
    baseUrl: "https://api.deepseek.com/anthropic",
    auth: { kind: "apiKey", style: "bearer" },
    description: "DeepSeek 的 Anthropic 兼容入口。",
    keyRequired: true,
  },
  {
    id: "openai",
    label: "OpenAI",
    name: "OpenAI",
    protocol: "openai",
    baseUrl: "https://api.openai.com/v1",
    auth: { kind: "apiKey", style: "bearer" },
    description: "OpenAI 官方或同风格的 OpenAI 兼容服务。",
    keyRequired: true,
  },
  {
    id: "anthropic",
    label: "Anthropic",
    name: "Anthropic",
    protocol: "anthropic",
    baseUrl: "https://api.anthropic.com",
    auth: { kind: "apiKey", style: "x-api-key" },
    description: "Anthropic 官方 Messages API。",
    keyRequired: true,
  },
  {
    id: "ollama",
    label: "Ollama",
    name: "Ollama",
    protocol: "openai",
    baseUrl: "http://127.0.0.1:11434/v1",
    auth: { kind: "none" },
    description: "本机 Ollama 的 OpenAI 兼容入口，不需要 API Key。",
    keyRequired: false,
  },
  {
    id: "commandcode",
    label: "Command Code",
    name: "Command Code",
    protocol: "anthropic",
    baseUrl: "https://api.commandcode.ai/provider",
    auth: { kind: "apiKey", style: "bearer" },
    description: "混合目录：Claude 走 Anthropic 接口，其他模型按目录走 OpenAI 接口。",
    keyRequired: true,
    discoveryParser: "commandcode",
  },
];

export function getProviderTemplate(id: string): ProviderTemplate | undefined {
  return PROVIDER_TEMPLATES.find((template) => template.id === id);
}
