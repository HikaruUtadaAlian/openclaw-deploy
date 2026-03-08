import os from "node:os";
import path from "node:path";
import { completeSimple, type AssistantMessage } from "@mariozechner/pi-ai";
import { describe, expect, it, vi, beforeEach } from "vitest";
import { getApiKeyForModel } from "../agents/model-auth.js";
import { resolveModel } from "../agents/pi-embedded-runner/model.js";
import type { OpenClawConfig } from "../config/config.js";
import { withEnv } from "../test-utils/env.js";
import * as tts from "./tts.js";

vi.mock("@mariozechner/pi-ai", () => ({
  completeSimple: vi.fn(),
  // Some auth helpers import oauth provider metadata at module load time.
  getOAuthProviders: () => [],
  getOAuthApiKey: vi.fn(async () => null),
}));

vi.mock("../agents/pi-embedded-runner/model.js", () => ({
  resolveModel: vi.fn((provider: string, modelId: string) => ({
    model: {
      provider,
      id: modelId,
      name: modelId,
      api: "openai-completions",
      reasoning: false,
      input: ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 128000,
      maxTokens: 8192,
    },
    authStorage: { profiles: {} },
    modelRegistry: { find: vi.fn() },
  })),
}));

vi.mock("../agents/model-auth.js", () => ({
  getApiKeyForModel: vi.fn(async () => ({
    apiKey: "test-api-key",
    source: "test",
    mode: "api-key",
  })),
  requireApiKey: vi.fn((auth: { apiKey?: string }) => auth.apiKey ?? ""),
}));

const {
  _test,
  resolveTtsConfig,
  maybeApplyTtsToPayload,
  getTtsProvider,
  listTtsFishVoices,
  getTtsFishVoice,
  setTtsFishVoice,
  textToSpeech,
} = tts;

const {
  isValidVoiceId,
  isValidOpenAIVoice,
  isValidOpenAIModel,
  OPENAI_TTS_MODELS,
  OPENAI_TTS_VOICES,
  parseTtsDirectives,
  resolveModelOverridePolicy,
  summarizeText,
  resolveOutputFormat,
  resolveEdgeOutputFormat,
} = _test;

const mockAssistantMessage = (content: AssistantMessage["content"]): AssistantMessage => ({
  role: "assistant",
  content,
  api: "openai-completions",
  provider: "openai",
  model: "gpt-4o-mini",
  usage: {
    input: 1,
    output: 1,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 2,
    cost: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: 0,
    },
  },
  stopReason: "stop",
  timestamp: Date.now(),
});

describe("tts", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(completeSimple).mockResolvedValue(
      mockAssistantMessage([{ type: "text", text: "Summary" }]),
    );
  });

  describe("isValidVoiceId", () => {
    it("validates ElevenLabs voice ID length and character rules", () => {
      const cases = [
        { value: "pMsXgVXv3BLzUgSXRplE", expected: true },
        { value: "21m00Tcm4TlvDq8ikWAM", expected: true },
        { value: "EXAVITQu4vr4xnSDxMaL", expected: true },
        { value: "a1b2c3d4e5", expected: true },
        { value: "a".repeat(40), expected: true },
        { value: "", expected: false },
        { value: "abc", expected: false },
        { value: "123456789", expected: false },
        { value: "a".repeat(41), expected: false },
        { value: "a".repeat(100), expected: false },
        { value: "pMsXgVXv3BLz-gSXRplE", expected: false },
        { value: "pMsXgVXv3BLz_gSXRplE", expected: false },
        { value: "pMsXgVXv3BLz gSXRplE", expected: false },
        { value: "../../../etc/passwd", expected: false },
        { value: "voice?param=value", expected: false },
      ] as const;
      for (const testCase of cases) {
        expect(isValidVoiceId(testCase.value), testCase.value).toBe(testCase.expected);
      }
    });
  });

  describe("isValidOpenAIVoice", () => {
    it("accepts all valid OpenAI voices including newer additions", () => {
      for (const voice of OPENAI_TTS_VOICES) {
        expect(isValidOpenAIVoice(voice)).toBe(true);
      }
      for (const newerVoice of ["ballad", "cedar", "juniper", "marin", "verse"]) {
        expect(isValidOpenAIVoice(newerVoice), newerVoice).toBe(true);
      }
    });

    it("rejects invalid voice names", () => {
      expect(isValidOpenAIVoice("invalid")).toBe(false);
      expect(isValidOpenAIVoice("")).toBe(false);
      expect(isValidOpenAIVoice("ALLOY")).toBe(false);
      expect(isValidOpenAIVoice("alloy ")).toBe(false);
      expect(isValidOpenAIVoice(" alloy")).toBe(false);
    });
  });

  describe("isValidOpenAIModel", () => {
    it("matches the supported model set and rejects unsupported values", () => {
      expect(OPENAI_TTS_MODELS).toContain("gpt-4o-mini-tts");
      expect(OPENAI_TTS_MODELS).toContain("tts-1");
      expect(OPENAI_TTS_MODELS).toContain("tts-1-hd");
      expect(OPENAI_TTS_MODELS).toHaveLength(3);
      expect(Array.isArray(OPENAI_TTS_MODELS)).toBe(true);
      expect(OPENAI_TTS_MODELS.length).toBeGreaterThan(0);
      const cases = [
        { model: "gpt-4o-mini-tts", expected: true },
        { model: "tts-1", expected: true },
        { model: "tts-1-hd", expected: true },
        { model: "invalid", expected: false },
        { model: "", expected: false },
        { model: "gpt-4", expected: false },
      ] as const;
      for (const testCase of cases) {
        expect(isValidOpenAIModel(testCase.model), testCase.model).toBe(testCase.expected);
      }
    });
  });

  describe("resolveOutputFormat", () => {
    it("selects opus for voice-bubble channels (telegram/feishu/whatsapp) and mp3 for others", () => {
      const cases = [
        {
          channel: "telegram",
          expected: {
            openai: "opus",
            elevenlabs: "opus_48000_64",
            extension: ".opus",
            voiceCompatible: true,
          },
        },
        {
          channel: "feishu",
          expected: {
            openai: "opus",
            elevenlabs: "opus_48000_64",
            extension: ".opus",
            voiceCompatible: true,
          },
        },
        {
          channel: "whatsapp",
          expected: {
            openai: "opus",
            elevenlabs: "opus_48000_64",
            extension: ".opus",
            voiceCompatible: true,
          },
        },
        {
          channel: "discord",
          expected: {
            openai: "mp3",
            elevenlabs: "mp3_44100_128",
            extension: ".mp3",
            voiceCompatible: false,
          },
        },
      ] as const;
      for (const testCase of cases) {
        const output = resolveOutputFormat(testCase.channel);
        expect(output.openai, testCase.channel).toBe(testCase.expected.openai);
        expect(output.elevenlabs, testCase.channel).toBe(testCase.expected.elevenlabs);
        expect(output.extension, testCase.channel).toBe(testCase.expected.extension);
        expect(output.voiceCompatible, testCase.channel).toBe(testCase.expected.voiceCompatible);
      }
    });
  });

  describe("resolveEdgeOutputFormat", () => {
    const baseCfg: OpenClawConfig = {
      agents: { defaults: { model: { primary: "openai/gpt-4o-mini" } } },
      messages: { tts: {} },
    };

    it("uses default edge output format unless overridden", () => {
      const cases = [
        {
          name: "default",
          cfg: baseCfg,
          expected: "audio-24khz-48kbitrate-mono-mp3",
        },
        {
          name: "override",
          cfg: {
            ...baseCfg,
            messages: {
              tts: {
                edge: { outputFormat: "audio-24khz-96kbitrate-mono-mp3" },
              },
            },
          } as OpenClawConfig,
          expected: "audio-24khz-96kbitrate-mono-mp3",
        },
      ] as const;
      for (const testCase of cases) {
        const config = resolveTtsConfig(testCase.cfg);
        expect(resolveEdgeOutputFormat(config), testCase.name).toBe(testCase.expected);
      }
    });
  });

  describe("resolveTtsConfig fish tuning", () => {
    const baseCfg: OpenClawConfig = {
      agents: { defaults: { model: { primary: "openai/gpt-4o-mini" } } },
      messages: { tts: {} },
    };

    it("resolves advanced fish generation settings", () => {
      const config = resolveTtsConfig({
        ...baseCfg,
        messages: {
          tts: {
            fish: {
              apiKey: "fish-key",
              baseUrl: "https://api.fish.audio/",
              model: "s1",
              referenceId: "ref_123",
              latency: "low",
              temperature: 0.7,
              topP: 0.8,
              chunkLength: 220,
              normalize: true,
              sampleRate: 44100,
              mp3Bitrate: 128,
              opusBitrate: 48,
              maxNewTokens: 900,
              repetitionPenalty: 1.2,
              prosody: { speed: 1.05, volume: 0.2 },
              minChunkLength: 40,
              conditionOnPreviousChunks: false,
              earlyStopThreshold: 0.9,
            },
          },
        },
      });

      expect(config.fish.apiKey).toBe("fish-key");
      expect(config.fish.baseUrl).toBe("https://api.fish.audio/");
      expect(config.fish.model).toBe("s1");
      expect(config.fish.referenceId).toBe("ref_123");
      expect(config.fish.latency).toBe("low");
      expect(config.fish.temperature).toBe(0.7);
      expect(config.fish.topP).toBe(0.8);
      expect(config.fish.chunkLength).toBe(220);
      expect(config.fish.normalize).toBe(true);
      expect(config.fish.sampleRate).toBe(44100);
      expect(config.fish.mp3Bitrate).toBe(128);
      expect(config.fish.opusBitrate).toBe(48);
      expect(config.fish.maxNewTokens).toBe(900);
      expect(config.fish.repetitionPenalty).toBe(1.2);
      expect(config.fish.prosody).toEqual({ speed: 1.05, volume: 0.2 });
      expect(config.fish.minChunkLength).toBe(40);
      expect(config.fish.conditionOnPreviousChunks).toBe(false);
      expect(config.fish.earlyStopThreshold).toBe(0.9);
    });
  });

  describe("fish voice profiles", () => {
    const baseCfg: OpenClawConfig = {
      agents: { defaults: { model: { primary: "openai/gpt-4o-mini" } } },
      messages: {
        tts: {
          provider: "fish",
          fish: {
            apiKey: "fish-key",
            model: "s1",
            referenceId: "base_reference",
            temperature: 0.2,
            activeVoice: "narrator",
            voices: {
              narrator: {
                voiceId: "voice_ref_narrator",
                temperature: 0.25,
              },
              excited: {
                referenceId: "voice_ref_excited",
                temperature: 0.9,
                topP: 0.6,
              },
            },
          },
        },
      },
    };

    it("lists configured fish voices and resolves selected voice from prefs", () => {
      const config = resolveTtsConfig(baseCfg);
      const voices = listTtsFishVoices(config);
      expect(voices).toEqual(["narrator", "excited"]);

      const prefsPath = path.join(os.tmpdir(), `tts-fish-voice-${Date.now()}-1.json`);
      expect(getTtsFishVoice(config, prefsPath)).toBe("narrator");

      setTtsFishVoice(prefsPath, "excited");
      expect(getTtsFishVoice(config, prefsPath)).toBe("excited");

      setTtsFishVoice(prefsPath, undefined);
      expect(getTtsFishVoice(config, prefsPath)).toBe("narrator");
    });

    it("applies selected fish voice profile params when generating audio", async () => {
      const config = resolveTtsConfig(baseCfg);
      const prefsPath = path.join(os.tmpdir(), `tts-fish-voice-${Date.now()}-2.json`);
      setTtsFishVoice(prefsPath, "excited");

      const originalFetch = globalThis.fetch;
      const fetchMock = vi.fn(async () => ({
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(8),
      }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      try {
        const result = await textToSpeech({
          text: "Hello from fish voice profile test",
          cfg: baseCfg,
          prefsPath,
          channel: "discord",
        });
        expect(result.success).toBe(true);
        expect(getTtsFishVoice(config, prefsPath)).toBe("excited");

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
        const request = calls[0]?.[1] ?? {};
        const body = JSON.parse(String(request.body ?? "{}")) as Record<string, unknown>;
        expect(body.reference_id).toBe("voice_ref_excited");
        expect(body.temperature).toBe(0.9);
        expect(body.top_p).toBe(0.6);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("applies fish voice override from model directives", async () => {
      const prefsPath = path.join(os.tmpdir(), `tts-fish-voice-${Date.now()}-3.json`);
      setTtsFishVoice(prefsPath, "narrator");

      const originalFetch = globalThis.fetch;
      const fetchMock = vi.fn(async () => ({
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(8),
      }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      try {
        const result = await textToSpeech({
          text: "Hello from fish directive override test",
          cfg: baseCfg,
          prefsPath,
          channel: "discord",
          overrides: { fishVoice: "excited" },
        });
        expect(result.success).toBe(true);

        expect(fetchMock).toHaveBeenCalledTimes(1);
        const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
        const request = calls[0]?.[1] ?? {};
        const body = JSON.parse(String(request.body ?? "{}")) as Record<string, unknown>;
        expect(body.reference_id).toBe("voice_ref_excited");
        expect(body.temperature).toBe(0.9);
        expect(body.top_p).toBe(0.6);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("does not auto-switch fish voice from text cues without explicit voice override", async () => {
      const routingCfg: OpenClawConfig = {
        agents: { defaults: { model: { primary: "openai/gpt-4o-mini" } } },
        messages: {
          tts: {
            provider: "fish",
            fish: {
              apiKey: "fish-key",
              model: "s1",
              activeVoice: "speak_ja_2000",
              voices: {
                singing_now: { voiceId: "voice_ref_singing" },
                speak_en_2000: { voiceId: "voice_ref_en" },
                speak_ja_2000: { voiceId: "voice_ref_ja" },
              },
            },
          },
        },
      };
      const prefsPath = path.join(os.tmpdir(), `tts-fish-voice-${Date.now()}-4.json`);

      const originalFetch = globalThis.fetch;
      const fetchMock = vi.fn(async () => ({
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(8),
      }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      try {
        await textToSpeech({
          text: "This is an English sentence for voice routing.",
          cfg: routingCfg,
          prefsPath,
          channel: "discord",
        });
        await textToSpeech({
          text: "これは日本語の読み上げテストです。",
          cfg: routingCfg,
          prefsPath,
          channel: "discord",
        });
        await textToSpeech({
          text: "请你唱这段副歌，情绪更强一点。",
          cfg: routingCfg,
          prefsPath,
          channel: "discord",
        });

        expect(fetchMock).toHaveBeenCalledTimes(3);
        const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
        const body1 = JSON.parse(String(calls[0]?.[1]?.body ?? "{}")) as Record<string, unknown>;
        const body2 = JSON.parse(String(calls[1]?.[1]?.body ?? "{}")) as Record<string, unknown>;
        const body3 = JSON.parse(String(calls[2]?.[1]?.body ?? "{}")) as Record<string, unknown>;

        expect(body1.reference_id).toBe("voice_ref_ja");
        expect(body2.reference_id).toBe("voice_ref_ja");
        expect(body3.reference_id).toBe("voice_ref_ja");
      } finally {
        globalThis.fetch = originalFetch;
      }
    });

    it("adjusts fish params from natural-language emotion cues without switching voice", async () => {
      const emotionCfg: OpenClawConfig = {
        agents: { defaults: { model: { primary: "openai/gpt-4o-mini" } } },
        messages: {
          tts: {
            provider: "fish",
            fish: {
              apiKey: "fish-key",
              model: "s1",
              activeVoice: "narrator",
              temperature: 0.7,
              topP: 0.8,
              repetitionPenalty: 1.2,
              prosody: { speed: 1, volume: 1 },
              voices: {
                narrator: { voiceId: "voice_ref_narrator" },
              },
            },
          },
        },
      };
      const prefsPath = path.join(os.tmpdir(), `tts-fish-voice-${Date.now()}-5.json`);

      const originalFetch = globalThis.fetch;
      const fetchMock = vi.fn(async () => ({
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(8),
      }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      try {
        await textToSpeech({
          text: "情绪:开心 请读这句话。",
          cfg: emotionCfg,
          prefsPath,
          channel: "discord",
        });
        await textToSpeech({
          text: "请用平静的语气读这句话。",
          cfg: emotionCfg,
          prefsPath,
          channel: "discord",
        });
        await textToSpeech({
          text: "这句没有情绪标签，应该回到默认参数。",
          cfg: emotionCfg,
          prefsPath,
          channel: "discord",
        });

        expect(fetchMock).toHaveBeenCalledTimes(3);
        const calls = fetchMock.mock.calls as unknown as Array<[string, RequestInit]>;
        const lively = JSON.parse(String(calls[0]?.[1]?.body ?? "{}")) as Record<string, unknown>;
        const calm = JSON.parse(String(calls[1]?.[1]?.body ?? "{}")) as Record<string, unknown>;
        const base = JSON.parse(String(calls[2]?.[1]?.body ?? "{}")) as Record<string, unknown>;

        expect(lively.reference_id).toBe("voice_ref_narrator");
        expect(lively.temperature).toBeCloseTo(0.78, 5);
        expect(lively.top_p).toBeCloseTo(0.85, 5);
        expect(lively.repetition_penalty).toBeCloseTo(1.2, 5);
        expect((lively.prosody as { speed: number; volume: number }).speed).toBeCloseTo(1.06, 5);
        expect((lively.prosody as { speed: number; volume: number }).volume).toBeCloseTo(1.08, 5);

        expect(calm.reference_id).toBe("voice_ref_narrator");
        expect(calm.temperature).toBeCloseTo(0.62, 5);
        expect(calm.top_p).toBeCloseTo(0.75, 5);
        expect(calm.repetition_penalty).toBeCloseTo(1.2, 5);
        expect((calm.prosody as { speed: number; volume: number }).speed).toBeCloseTo(0.92, 5);
        expect((calm.prosody as { speed: number; volume: number }).volume).toBeCloseTo(0.94, 5);

        expect(base.reference_id).toBe("voice_ref_narrator");
        expect(base.temperature).toBeCloseTo(0.7, 5);
        expect(base.top_p).toBeCloseTo(0.8, 5);
        expect(base.repetition_penalty).toBeCloseTo(1.2, 5);
        expect((base.prosody as { speed: number; volume: number }).speed).toBeCloseTo(1, 5);
        expect((base.prosody as { speed: number; volume: number }).volume).toBeCloseTo(1, 5);
      } finally {
        globalThis.fetch = originalFetch;
      }
    });
  });

  describe("parseTtsDirectives", () => {
    it("extracts overrides and strips directives when enabled", () => {
      const policy = resolveModelOverridePolicy({ enabled: true, allowProvider: true });
      const input =
        "Hello [[tts:provider=elevenlabs voiceId=pMsXgVXv3BLzUgSXRplE stability=0.4 speed=1.1]] world\n\n" +
        "[[tts:text]](laughs) Read the song once more.[[/tts:text]]";
      const result = parseTtsDirectives(input, policy);

      expect(result.cleanedText).not.toContain("[[tts:");
      expect(result.ttsText).toBe("(laughs) Read the song once more.");
      expect(result.overrides.provider).toBe("elevenlabs");
      expect(result.overrides.elevenlabs?.voiceId).toBe("pMsXgVXv3BLzUgSXRplE");
      expect(result.overrides.elevenlabs?.voiceSettings?.stability).toBe(0.4);
      expect(result.overrides.elevenlabs?.voiceSettings?.speed).toBe(1.1);
    });

    it("accepts edge as provider override", () => {
      const policy = resolveModelOverridePolicy({ enabled: true, allowProvider: true });
      const input = "Hello [[tts:provider=edge]] world";
      const result = parseTtsDirectives(input, policy);

      expect(result.overrides.provider).toBe("edge");
    });

    it("rejects provider override by default while keeping voice overrides enabled", () => {
      const policy = resolveModelOverridePolicy({ enabled: true });
      const input = "Hello [[tts:provider=edge voice=alloy]] world";
      const result = parseTtsDirectives(input, policy);

      expect(result.overrides.provider).toBeUndefined();
      expect(result.overrides.openai?.voice).toBe("alloy");
    });

    it("accepts fish voice profile override", () => {
      const policy = resolveModelOverridePolicy({ enabled: true, allowVoice: true });
      const input = "Hello [[tts:fish_voice=speak_ja_2000]] world";
      const result = parseTtsDirectives(input, policy);

      expect(result.overrides.fishVoice).toBe("speak_ja_2000");
    });

    it("keeps text intact when overrides are disabled", () => {
      const policy = resolveModelOverridePolicy({ enabled: false });
      const input = "Hello [[tts:voice=alloy]] world";
      const result = parseTtsDirectives(input, policy);

      expect(result.cleanedText).toBe(input);
      expect(result.overrides.provider).toBeUndefined();
    });
  });

  describe("summarizeText", () => {
    const baseCfg: OpenClawConfig = {
      agents: { defaults: { model: { primary: "openai/gpt-4o-mini" } } },
      messages: { tts: {} },
    };
    const baseConfig = resolveTtsConfig(baseCfg);

    it("summarizes text and returns result with metrics", async () => {
      const mockSummary = "This is a summarized version of the text.";
      vi.mocked(completeSimple).mockResolvedValue(
        mockAssistantMessage([{ type: "text", text: mockSummary }]),
      );

      const longText = "A".repeat(2000);
      const result = await summarizeText({
        text: longText,
        targetLength: 1500,
        cfg: baseCfg,
        config: baseConfig,
        timeoutMs: 30_000,
      });

      expect(result.summary).toBe(mockSummary);
      expect(result.inputLength).toBe(2000);
      expect(result.outputLength).toBe(mockSummary.length);
      expect(result.latencyMs).toBeGreaterThanOrEqual(0);
      expect(completeSimple).toHaveBeenCalledTimes(1);
    });

    it("calls the summary model with the expected parameters", async () => {
      await summarizeText({
        text: "Long text to summarize",
        targetLength: 500,
        cfg: baseCfg,
        config: baseConfig,
        timeoutMs: 30_000,
      });

      const callArgs = vi.mocked(completeSimple).mock.calls[0];
      expect(callArgs?.[1]?.messages?.[0]?.role).toBe("user");
      expect(callArgs?.[2]?.maxTokens).toBe(250);
      expect(callArgs?.[2]?.temperature).toBe(0.3);
      expect(getApiKeyForModel).toHaveBeenCalledTimes(1);
    });

    it("uses summaryModel override when configured", async () => {
      const cfg: OpenClawConfig = {
        agents: { defaults: { model: { primary: "anthropic/claude-opus-4-5" } } },
        messages: { tts: { summaryModel: "openai/gpt-4.1-mini" } },
      };
      const config = resolveTtsConfig(cfg);
      await summarizeText({
        text: "Long text to summarize",
        targetLength: 500,
        cfg,
        config,
        timeoutMs: 30_000,
      });

      expect(resolveModel).toHaveBeenCalledWith("openai", "gpt-4.1-mini", undefined, cfg);
    });

    it("validates targetLength bounds", async () => {
      const cases = [
        { targetLength: 99, shouldThrow: true },
        { targetLength: 100, shouldThrow: false },
        { targetLength: 10000, shouldThrow: false },
        { targetLength: 10001, shouldThrow: true },
      ] as const;
      for (const testCase of cases) {
        const call = summarizeText({
          text: "text",
          targetLength: testCase.targetLength,
          cfg: baseCfg,
          config: baseConfig,
          timeoutMs: 30_000,
        });
        if (testCase.shouldThrow) {
          await expect(call, String(testCase.targetLength)).rejects.toThrow(
            `Invalid targetLength: ${testCase.targetLength}`,
          );
        } else {
          await expect(call, String(testCase.targetLength)).resolves.toBeDefined();
        }
      }
    });

    it("throws when summary output is missing or empty", async () => {
      const cases = [
        { name: "no summary blocks", message: mockAssistantMessage([]) },
        {
          name: "empty summary content",
          message: mockAssistantMessage([{ type: "text", text: "   " }]),
        },
      ] as const;
      for (const testCase of cases) {
        vi.mocked(completeSimple).mockResolvedValue(testCase.message);
        await expect(
          summarizeText({
            text: "text",
            targetLength: 500,
            cfg: baseCfg,
            config: baseConfig,
            timeoutMs: 30_000,
          }),
          testCase.name,
        ).rejects.toThrow("No summary returned");
      }
    });
  });

  describe("getTtsProvider", () => {
    const baseCfg: OpenClawConfig = {
      agents: { defaults: { model: { primary: "openai/gpt-4o-mini" } } },
      messages: { tts: {} },
    };

    it("selects provider based on available API keys", () => {
      const cases = [
        {
          env: {
            OPENAI_API_KEY: "test-openai-key",
            ELEVENLABS_API_KEY: undefined,
            XI_API_KEY: undefined,
          },
          prefsPath: "/tmp/tts-prefs-openai.json",
          expected: "openai",
        },
        {
          env: {
            OPENAI_API_KEY: undefined,
            ELEVENLABS_API_KEY: "test-elevenlabs-key",
            XI_API_KEY: undefined,
          },
          prefsPath: "/tmp/tts-prefs-elevenlabs.json",
          expected: "elevenlabs",
        },
        {
          env: {
            OPENAI_API_KEY: undefined,
            ELEVENLABS_API_KEY: undefined,
            XI_API_KEY: undefined,
          },
          prefsPath: "/tmp/tts-prefs-edge.json",
          expected: "edge",
        },
      ] as const;

      for (const testCase of cases) {
        withEnv(testCase.env, () => {
          const config = resolveTtsConfig(baseCfg);
          const provider = getTtsProvider(config, testCase.prefsPath);
          expect(provider).toBe(testCase.expected);
        });
      }
    });
  });

  describe("maybeApplyTtsToPayload", () => {
    const baseCfg: OpenClawConfig = {
      agents: { defaults: { model: { primary: "openai/gpt-4o-mini" } } },
      messages: {
        tts: {
          auto: "inbound",
          provider: "openai",
          openai: { apiKey: "test-key", model: "gpt-4o-mini-tts", voice: "alloy" },
        },
      },
    };

    const withMockedAutoTtsFetch = async (
      run: (fetchMock: ReturnType<typeof vi.fn>) => Promise<void>,
    ) => {
      const prevPrefs = process.env.OPENCLAW_TTS_PREFS;
      process.env.OPENCLAW_TTS_PREFS = `/tmp/tts-test-${Date.now()}.json`;
      const originalFetch = globalThis.fetch;
      const fetchMock = vi.fn(async () => ({
        ok: true,
        arrayBuffer: async () => new ArrayBuffer(1),
      }));
      globalThis.fetch = fetchMock as unknown as typeof fetch;
      try {
        await run(fetchMock);
      } finally {
        globalThis.fetch = originalFetch;
        process.env.OPENCLAW_TTS_PREFS = prevPrefs;
      }
    };

    const taggedCfg: OpenClawConfig = {
      ...baseCfg,
      messages: {
        ...baseCfg.messages!,
        tts: { ...baseCfg.messages!.tts, auto: "tagged" },
      },
    };

    it("applies inbound auto-TTS gating by audio status and cleaned text length", async () => {
      const cases = [
        {
          name: "inbound gating blocks non-audio",
          payload: { text: "Hello world" },
          inboundAudio: false,
          expectedFetchCalls: 0,
          expectSamePayload: true,
        },
        {
          name: "inbound gating blocks too-short cleaned text",
          payload: { text: "### **bold**" },
          inboundAudio: true,
          expectedFetchCalls: 0,
          expectSamePayload: true,
        },
        {
          name: "inbound gating allows audio with real text",
          payload: { text: "Hello world" },
          inboundAudio: true,
          expectedFetchCalls: 1,
          expectSamePayload: false,
        },
      ] as const;

      for (const testCase of cases) {
        await withMockedAutoTtsFetch(async (fetchMock) => {
          const result = await maybeApplyTtsToPayload({
            payload: testCase.payload,
            cfg: baseCfg,
            kind: "final",
            inboundAudio: testCase.inboundAudio,
          });
          expect(fetchMock, testCase.name).toHaveBeenCalledTimes(testCase.expectedFetchCalls);
          if (testCase.expectSamePayload) {
            expect(result, testCase.name).toBe(testCase.payload);
          } else {
            expect(result.mediaUrl, testCase.name).toBeDefined();
          }
        });
      }
    });

    it("skips auto-TTS in tagged mode unless a tts tag is present", async () => {
      await withMockedAutoTtsFetch(async (fetchMock) => {
        const payload = { text: "Hello world" };
        const result = await maybeApplyTtsToPayload({
          payload,
          cfg: taggedCfg,
          kind: "final",
        });

        expect(result).toBe(payload);
        expect(fetchMock).not.toHaveBeenCalled();
      });
    });

    it("runs auto-TTS in tagged mode when tags are present", async () => {
      await withMockedAutoTtsFetch(async (fetchMock) => {
        const result = await maybeApplyTtsToPayload({
          payload: { text: "[[tts:text]]Hello world[[/tts:text]]" },
          cfg: taggedCfg,
          kind: "final",
        });

        expect(result.mediaUrl).toBeDefined();
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });
    });

    it("still executes explicit TTS tags when auto mode is off", async () => {
      const offCfg: OpenClawConfig = {
        ...baseCfg,
        messages: {
          ...baseCfg.messages!,
          tts: { ...baseCfg.messages!.tts, auto: "off" },
        },
      };

      await withMockedAutoTtsFetch(async (fetchMock) => {
        const result = await maybeApplyTtsToPayload({
          payload: { text: "[[tts:text]]Hello world from explicit directive[[/tts:text]]" },
          cfg: offCfg,
          kind: "final",
        });

        expect(result.mediaUrl).toBeDefined();
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });
    });
  });
});
