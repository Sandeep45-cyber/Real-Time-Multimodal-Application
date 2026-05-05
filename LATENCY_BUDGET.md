# Latency Budget — Real-Time Voice Assistant

## Overview

This document decomposes the end-to-end latency of the voice assistant pipeline into a detailed per-stage budget. In human conversation, response times above **300ms** feel noticeably delayed, and above **800ms** feel broken. Our target is **< 800ms** end-to-end for the complete pipeline.

## Pipeline Stages

```
┌─────────┐    ┌─────────┐    ┌─────────┐    ┌─────────┐    ┌─────────┐
│ Audio   │───▶│  STT    │───▶│  LLM    │───▶│  TTS    │───▶│ Audio   │
│ Capture │    │ Engine  │    │ Process │    │ Engine  │    │Playback │
│  20ms   │    │ 150ms   │    │ 300ms   │    │ 150ms   │    │  20ms   │
└─────────┘    └─────────┘    └─────────┘    └─────────┘    └─────────┘
      │              │              │              │              │
      ▼              ▼              ▼              ▼              ▼
   Network        Network                      Network        Buffer
    ≤30ms          ≤30ms                        ≤30ms         Startup
```

## Detailed Budget Breakdown

| Stage | Component | Target Latency | Timeout | Budget % | Notes |
|-------|-----------|---------------|---------|----------|-------|
| 1. Audio Capture | Web Audio API → PCM buffer | 20ms | — | 2.9% | Buffer size: 4096 samples @ 16kHz |
| 2. Network (C→S) | WebSocket binary frame | 30ms | 200ms | 4.3% | Same-region: <5ms, Cross-region: 30-100ms |
| 3. Speech-to-Text | Streaming STT engine | 150ms | 500ms | 21.4% | Includes interim results, VAD processing |
| 4. LLM Inference | Time-to-first-token (TTFT) | 300ms | 2000ms | 42.9% | **Largest bottleneck** — TTFT is critical |
| 5. Text-to-Speech | Time-to-first-chunk | 150ms | 1000ms | 21.4% | Streaming synthesis, not full utterance |
| 6. Network (S→C) | WebSocket binary frame | 30ms | 200ms | 4.3% | Audio chunk delivery |
| 7. Audio Playback | Buffer queueing + output | 20ms | — | 2.9% | AudioBufferSourceNode scheduling |
| **Total** | | **~700ms** | | **100%** | Target: <800ms |

## Per-Stage Deep Dive

### Stage 1: Audio Capture (20ms)

**Components:**
- `getUserMedia()` stream setup (one-time)
- `ScriptProcessorNode` buffer collection (per-frame)
- Float32 → Int16 PCM conversion

**Budget rationale:**
- Buffer size of 4096 samples at 16kHz = 256ms of audio per frame
- The actual capture overhead is minimal (~2-5ms)
- We budget 20ms to account for event loop scheduling variance

**Optimization strategies:**
- Use `AudioWorklet` instead of `ScriptProcessor` for lower latency
- Reduce buffer size to 2048 (128ms) for faster turn-around
- Run VAD on the audio thread, not main thread

### Stage 2: Network Transit — Client → Server (30ms)

**Components:**
- WebSocket frame encoding
- TCP/TLS overhead
- Network transit

**Budget rationale:**
- Same-datacenter: <1ms
- Same-region: 5-20ms
- Cross-region: 30-100ms
- Our budget assumes same-region deployment

**Timeout: 200ms**
- If a frame doesn't arrive in 200ms, it's stale — drop it
- Audio frames are time-sensitive; late frames are worse than dropped frames

**Optimization strategies:**
- Co-locate server in the same region as users
- Use WebRTC DataChannel for sub-100ms P2P delivery
- Implement adaptive bitrate based on `bufferedAmount`

### Stage 3: Speech-to-Text (150ms)

**Components:**
- Audio preprocessing (normalization, noise reduction)
- Model inference (streaming mode)
- Interim + final result generation

**Budget rationale:**
- Streaming STT (Deepgram, Google Cloud STT) typically achieves 100-200ms for partial results
- End-of-utterance detection adds 50-100ms
- Our simulated engine targets 150ms average

**Timeout: 500ms**
- After 500ms, trigger fallback
- Don't wait for a slow STT service — use partial results or text echo

**Fallback strategy:**
- Return "Transcription unavailable" message
- Allow user to switch to text input
- Use cached/previous transcript if contextually appropriate

**Degradation indicators:**
- p90 > 300ms triggers WARNING
- p99 > 500ms or circuit OPEN triggers CRITICAL

### Stage 4: LLM Inference (300ms — TTFT)

**This is the critical path bottleneck.**

**Components:**
- Token preparation and prompt formatting
- Model inference (time-to-first-token)
- Streaming token generation (subsequent tokens)

**Budget rationale:**
- TTFT is the most impactful latency metric for perceived responsiveness
- Modern APIs: GPT-4o ~200ms, Claude Haiku ~150ms, Groq ~100ms
- Streaming subsequent tokens at 30ms/token is acceptable
- We budget 300ms for TTFT + jitter headroom

**Timeout: 2000ms**
- LLM is the most variable stage
- 2s timeout prevents hanging on cold starts or overloaded APIs
- In practice, most requests should be well under 1s

**Fallback strategy:**
- Return canned response: "I'm having trouble processing. Please try again."
- Semantic cache hit (for repeated queries): <10ms
- Lighter model fallback (GPT-4 → GPT-3.5): ~50% latency reduction

**Optimization strategies:**
- Use streaming responses — don't wait for full generation
- Semantic caching for common queries
- Model warmup / keepalive connections
- Shorter system prompts reduce TTFT
- Use fastest available model that meets quality threshold

### Stage 5: Text-to-Speech (150ms)

**Components:**
- Text preprocessing and phoneme conversion
- Neural voice synthesis
- Audio chunk encoding and streaming

**Budget rationale:**
- Modern TTS (ElevenLabs, Azure Neural) achieves 100-250ms time-to-first-chunk
- We only need the first chunk to start playback — full synthesis continues in parallel
- Our budget targets the TTFC (time-to-first-chunk), not total synthesis time

**Timeout: 1000ms**
- TTS is more predictable than LLM but can spike on long text
- 1s timeout prevents blocking on synthesis failures

**Fallback strategy:**
- Drop to browser's Web Speech Synthesis API (0ms server latency)
- Quality degradation is acceptable over silence
- Send text-only response for visual fallback

### Stage 6: Network Transit — Server → Client (30ms)

Same as Stage 2, but for audio data flowing back.

**Additional considerations:**
- Audio chunks are larger (4-16KB each)
- Multiple chunks per response — first chunk is most time-critical
- Backpressure: monitor `bufferedAmount` on WebSocket

### Stage 7: Audio Playback (20ms)

**Components:**
- PCM → AudioBuffer conversion
- AudioBufferSourceNode scheduling
- Audio output device latency (`AudioContext.outputLatency`)

**Budget rationale:**
- Web Audio scheduling is very fast (<5ms)
- The actual device output latency varies (5-40ms for speakers, 50-200ms for Bluetooth)
- We budget 20ms for non-Bluetooth output

**Optimization strategies:**
- Pre-create AudioBuffer objects to avoid GC pressure
- Use `AudioContext.outputLatency` to account for device latency
- Chain AudioBufferSourceNodes for gapless playback

## Timeout Strategy

### Principles

1. **Fail fast** — In real-time audio, a stale response is worse than no response
2. **Per-stage timeouts** — Each stage has its own budget, not just an overall timeout
3. **AbortController cancellation** — Clean up in-flight work when timeout fires
4. **Feedback on timeout** — User sees timeout state in the latency dashboard
5. **No retry storms** — Limited retries (max 1-2) with jitter to prevent cascading failures

### Timeout Hierarchy

```
Overall Pipeline Timeout: 5000ms (absolute safety net)
├── STT Timeout:    500ms  (strict — stale transcripts are useless)
├── LLM Timeout:   2000ms  (lenient — most variable stage)
└── TTS Timeout:   1000ms  (moderate — quality vs speed trade-off)
```

### Timeout Handling Flow

```
1. Stage starts → start timer
2. Timer expires before completion:
   a. AbortController.abort() → cancels in-flight work
   b. TimeoutError emitted with stage + duration context
   c. Circuit breaker records failure
   d. If threshold reached → circuit opens
3. If circuit is OPEN:
   a. Skip stage entirely (O(1) check)
   b. Execute fallback immediately
   c. Log fallback activation
4. Pipeline continues with degraded result
```

## Budget Violation Handling

### Detection

The LatencyTracker monitors each stage and flags violations:
- **Soft violation**: Stage exceeds budget but under timeout (**warning**)
- **Hard violation**: Stage hits timeout (**error** → circuit breaker failure)

### Metrics

We track percentile-based metrics, not averages:
- **p50**: Median experience — should always be within budget
- **p90**: Tail experience — should be within 1.5x budget
- **p99**: Worst case — should be within timeout
- **Violation rate**: % of requests with any stage over budget

### Dashboard Indicators

| Metric | Green | Amber | Red |
|--------|-------|-------|-----|
| Stage latency | ≤ budget | 75-100% of budget | > budget |
| E2E latency | ≤ 700ms | 700-1000ms | > 1000ms |
| p99 | ≤ budget × 1.5 | budget × 1.5 - 2.0 | > budget × 2.0 |
| Circuit state | CLOSED | HALF_OPEN | OPEN |

## Industry Benchmarks

| Platform | Reported E2E Latency | Architecture |
|----------|---------------------|-------------|
| GPT-4o Realtime | ~300ms | Voice-to-voice native |
| Google Gemini Live | ~500ms | Multimodal streaming |
| Amazon Lex + Polly | ~800-1200ms | Traditional pipeline |
| Traditional STT+LLM+TTS | 1500-3000ms | Sequential, non-streaming |
| **This project (simulated)** | **~700ms** | **Streaming pipeline** |

Our architecture achieves competitive latency through:
1. Streaming at every stage (no waiting for full results)
2. Circuit breakers for instant fail-fast
3. Per-stage timeouts with clean cancellation
4. Graceful degradation instead of total failure
