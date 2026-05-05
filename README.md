# 🎙️ Real-Time Multimodal Voice Assistant

A production-grade real-time voice assistant demonstrating streaming pipelines, latency budgeting, circuit breakers, graceful degradation, and timeout handling.

![Node.js](https://img.shields.io/badge/Node.js-18%2B-339933?logo=node.js)
![WebSocket](https://img.shields.io/badge/WebSocket-Real--time-blue)
![License](https://img.shields.io/badge/License-MIT-yellow)

## Architecture

```
Client (Browser)                          Server (Node.js)
┌─────────────────────────┐              ┌─────────────────────────┐
│  🎙️ Audio Capture       │              │  Pipeline Orchestrator  │
│  (Web Audio API)        │              │                         │
│                         │   WebSocket  │  ┌───────────────────┐  │
│  〰️ Waveform Visualizer │◄────────────►│  │ STT Engine        │  │
│  (Canvas 60fps)         │   Binary +   │  │ + Circuit Breaker │  │
│                         │   JSON       │  │ + Timeout Handler │  │
│  📊 Latency Dashboard   │              │  └────────┬──────────┘  │
│  (Real-time metrics)    │              │           ▼              │
│                         │              │  ┌───────────────────┐  │
│  🛡️ Health Gauge        │              │  │ LLM Processor     │  │
│  (Circuit states)       │              │  │ + Circuit Breaker │  │
│                         │              │  │ + Timeout Handler │  │
│  🔧 Chaos Controls      │              │  └────────┬──────────┘  │
│  (Testing panel)        │              │           ▼              │
│                         │              │  ┌───────────────────┐  │
│  🔊 Audio Playback      │              │  │ TTS Engine        │  │
│  (Streaming output)     │              │  │ + Circuit Breaker │  │
│                         │              │  │ + Timeout Handler │  │
└─────────────────────────┘              │  └───────────────────┘  │
                                         │                         │
                                         │  📈 Latency Tracker     │
                                         │  🏥 Health Monitor      │
                                         └─────────────────────────┘
```

## Features

### Real-Time Streaming Pipeline
- **Audio → STT → LLM → TTS → Playback** with streaming at every stage
- Interim transcription results (partial STT)
- Token-by-token LLM streaming
- Chunk-based TTS audio delivery
- Barge-in detection (user interrupts assistant)

### Latency Budget System
- **Detailed per-stage latency tracking** with configurable budgets
- p50/p90/p99 percentile statistics
- Budget violation detection and alerting
- Real-time latency bar visualization with budget markers
- End-to-end latency monitoring

### Resilience & Graceful Degradation
- **Circuit Breaker** pattern (CLOSED → OPEN → HALF_OPEN states)
- Per-stage **timeout handling** with AbortController cancellation
- **Retry policy** with exponential backoff and jitter
- **Fallback strategies** per stage:
  - STT fallback: "Transcription unavailable" message
  - LLM fallback: Canned response
  - TTS fallback: Browser Web Speech Synthesis API
- Visual degradation banner and toast notifications

### Chaos Engineering Controls
- Adjustable failure rates per pipeline stage (0-100%)
- Force circuit breaker states (OPEN/CLOSED)
- Trip all circuits simultaneously
- Real-time observation of degradation behavior

### Premium Dashboard UI
- Dark glassmorphism design with animated accents
- Canvas-based input/output waveform visualization (60fps)
- Animated pipeline flow diagram
- Health score gauge with ring animation
- Circuit breaker state indicators
- Toast notification system

## Quick Start

### Prerequisites
- Node.js 18+
- npm

### Installation

```bash
git clone https://github.com/Sandeep45-cyber/Real-Time-Multimodal-Application.git
cd Real-Time-Multimodal-Application

# Install dependencies
npm install

# Copy environment config (optional)
cp .env.example .env
```

### Run

```bash
# Development mode (with auto-reload)
npm run dev

# Production mode
npm start
```

Open http://localhost:3000 in your browser.

### Run Tests

```bash
npm test
```

## Usage

1. **Voice Input**: Click the record button (or press Space) to speak
2. **Text Input**: Type in the text box as a fallback when mic is unavailable
3. **Monitor**: Watch the latency dashboard update in real-time
4. **Test Resilience**: Use the Chaos Engineering panel to inject failures:
   - Slide failure rate sliders to simulate service degradation
   - Click "Trip All Circuits" to see graceful degradation in action
   - Watch circuit states transition and fallbacks activate

## Project Structure

```
src/
├── server/
│   ├── index.js                   # Express + WebSocket server
│   ├── pipeline/
│   │   ├── PipelineOrchestrator.js # Main pipeline: STT → LLM → TTS
│   │   ├── STTEngine.js           # Speech-to-Text (simulated)
│   │   ├── LLMProcessor.js        # LLM inference (simulated)
│   │   └── TTSEngine.js           # Text-to-Speech (simulated)
│   ├── resilience/
│   │   ├── CircuitBreaker.js      # Circuit breaker (3-state)
│   │   ├── TimeoutHandler.js      # Per-stage timeouts + AbortController
│   │   └── RetryPolicy.js         # Exponential backoff with jitter
│   ├── monitoring/
│   │   ├── LatencyTracker.js      # Rolling percentiles + budget tracking
│   │   └── HealthMonitor.js       # Composite health score
│   └── utils/
│       ├── config.js              # Centralized configuration
│       └── logger.js              # Structured logging
└── client/
    ├── index.html                 # Dashboard UI
    ├── css/styles.css             # Dark glassmorphism design system
    └── js/
        ├── app.js                 # Main controller
        ├── AudioCapture.js        # Web Audio API mic capture + VAD
        ├── AudioPlayback.js       # Streaming playback + browser TTS fallback
        ├── WebSocketManager.js    # Auto-reconnecting WebSocket client
        ├── WaveformVisualizer.js  # Canvas waveform rendering
        ├── LatencyDashboard.js    # Real-time latency visualization
        └── DegradationUI.js       # Health indicators + toasts
```

## Configuration

All settings are configurable via environment variables (see `.env.example`):

| Variable | Default | Description |
|----------|---------|-------------|
| `PORT` | 3000 | Server port |
| `SIM_STT_LATENCY` | 150 | Simulated STT latency (ms) |
| `SIM_LLM_TTFT` | 250 | Simulated LLM time-to-first-token (ms) |
| `SIM_TTS_LATENCY` | 120 | Simulated TTS latency (ms) |
| `BUDGET_STT` | 500 | STT timeout budget (ms) |
| `BUDGET_LLM` | 2000 | LLM timeout budget (ms) |
| `BUDGET_TTS` | 1000 | TTS timeout budget (ms) |
| `CB_FAILURE_THRESHOLD` | 5 | Circuit breaker failure threshold |
| `CB_RESET_TIMEOUT` | 30000 | Circuit breaker reset timeout (ms) |

## Latency Budget

See [LATENCY_BUDGET.md](LATENCY_BUDGET.md) for the complete latency decomposition.

| Stage | Target | Timeout | Fallback |
|-------|--------|---------|----------|
| Audio Capture | 20ms | — | — |
| STT | 150ms | 500ms | Echo text fallback |
| LLM (TTFT) | 300ms | 2000ms | Canned response |
| TTS | 150ms | 1000ms | Browser Web Speech API |
| Audio Playback | 20ms | — | — |
| **End-to-End** | **~700ms** | **5000ms** | **Graceful degradation** |

## Design Decisions

1. **Simulated backends** — No API keys required for demo. Architecture supports drop-in replacement with real services.
2. **Per-stage circuit breakers** — Each pipeline stage fails independently, enabling partial degradation.
3. **Streaming at every stage** — Interim STT results, LLM token streaming, and chunked TTS minimize perceived latency.
4. **AbortController for timeouts** — Clean cancellation of in-flight work, not just ignoring results.
5. **O(1) circuit state checks** — Critical for real-time; no blocking on health checks.
6. **Exponential backoff with jitter** — Prevents retry storms under concurrent load.

## API Endpoints

| Method | Path | Description |
|--------|------|-------------|
| GET | `/health` | System health (circuits, latency, score) |
| GET | `/api/config` | Current configuration |
| POST | `/api/pipeline/fail-rates` | Set simulated failure rates |
| POST | `/api/pipeline/latencies` | Set simulated latencies |
| POST | `/api/circuit/:name/force` | Force circuit state |
| WS | `/ws` | WebSocket endpoint |

## License

MIT
