const http = require('http');
const express = require('express');
const { WebSocketServer } = require('ws');
const path = require('path');
const { v4: uuidv4 } = require('uuid');
const config = require('./utils/config');
const Logger = require('./utils/logger');
const PipelineOrchestrator = require('./pipeline/PipelineOrchestrator');
const HealthMonitor = require('./monitoring/HealthMonitor');

const log = new Logger('server');
const app = express();
const server = http.createServer(app);

// ─── Static Files ────────────────────────────────────────────
app.use(express.static(path.join(__dirname, '../client')));
app.use(express.json());

// ─── Initialize Pipeline ─────────────────────────────────────
const pipeline = new PipelineOrchestrator();

// ─── Initialize Health Monitor ───────────────────────────────
const healthMonitor = new HealthMonitor({ broadcastInterval: 2000 });

// Register pipeline components with health monitor
const circuits = pipeline.getCircuitBreakers();
for (const [name, cb] of Object.entries(circuits)) {
  healthMonitor.registerCircuitBreaker(name, cb);
}
healthMonitor.registerLatencyTracker(pipeline.latencyTracker);
healthMonitor.registerTimeoutHandler(pipeline.timeoutHandler);

// ─── REST Endpoints ──────────────────────────────────────────
app.get('/health', healthMonitor.healthEndpoint());

app.get('/api/config', (req, res) => {
  res.json({
    budget: config.budget,
    simulation: config.simulation,
    circuitBreaker: config.circuitBreaker,
  });
});

app.post('/api/pipeline/fail-rates', (req, res) => {
  const { stt, llm, tts } = req.body;
  pipeline.setFailRates({ stt, llm, tts });
  res.json({ success: true, failRates: { stt, llm, tts } });
});

app.post('/api/pipeline/latencies', (req, res) => {
  const { stt, llm, tts } = req.body;
  pipeline.setLatencies({ stt, llm, tts });
  res.json({ success: true, latencies: { stt, llm, tts } });
});

app.post('/api/circuit/:name/force', (req, res) => {
  const { name } = req.params;
  const { state } = req.body;
  const cb = circuits[name];
  if (!cb) return res.status(404).json({ error: `Unknown circuit: ${name}` });
  try {
    cb.forceState(state);
    res.json({ success: true, circuit: name, state });
  } catch (e) {
    res.status(400).json({ error: e.message });
  }
});

// ─── WebSocket Server ────────────────────────────────────────
const wss = new WebSocketServer({
  server,
  maxPayload: config.websocket.maxPayloadSize,
  path: '/ws',
});

const clients = new Map(); // ws → clientInfo

wss.on('connection', (ws, req) => {
  const clientId = uuidv4();
  const clientInfo = {
    id: clientId,
    connectedAt: Date.now(),
    lastPing: Date.now(),
    activeRequest: null,
  };
  clients.set(ws, clientInfo);
  healthMonitor.setConnectionCount(clients.size);

  log.info(`Client connected: ${clientId.slice(0, 8)} (total: ${clients.size})`);

  // Send initial config
  send(ws, {
    type: 'connected',
    clientId,
    config: {
      budget: config.budget,
      simulation: config.simulation,
    },
  });

  // ── Heartbeat ──
  const heartbeat = setInterval(() => {
    if (Date.now() - clientInfo.lastPing > config.websocket.heartbeatTimeout) {
      log.warn(`Client ${clientId.slice(0, 8)} heartbeat timeout, closing`);
      ws.terminate();
      return;
    }
    send(ws, { type: 'ping', timestamp: Date.now() });
  }, config.websocket.heartbeatInterval);

  // ── Message Handler ──
  ws.on('message', async (data, isBinary) => {
    try {
      if (isBinary) {
        // Binary data = audio chunk from microphone
        await handleAudioMessage(ws, clientInfo, data);
      } else {
        // Text data = JSON control message
        const message = JSON.parse(data.toString());
        await handleControlMessage(ws, clientInfo, message);
      }
    } catch (error) {
      log.error(`Message handling error: ${error.message}`);
      send(ws, { type: 'error', message: error.message });
    }
  });

  ws.on('close', () => {
    clearInterval(heartbeat);
    if (clientInfo.activeRequest) {
      pipeline.cancelRequest(clientInfo.activeRequest);
    }
    clients.delete(ws);
    healthMonitor.setConnectionCount(clients.size);
    log.info(`Client disconnected: ${clientId.slice(0, 8)} (total: ${clients.size})`);
  });

  ws.on('error', (error) => {
    log.error(`WebSocket error for ${clientId.slice(0, 8)}: ${error.message}`);
  });
});

/**
 * Handle binary audio message — run through the pipeline.
 */
async function handleAudioMessage(ws, clientInfo, audioData) {
  // Cancel any in-flight request (barge-in)
  if (clientInfo.activeRequest) {
    pipeline.cancelRequest(clientInfo.activeRequest);
    clientInfo.activeRequest = null;
  }

  const result = await pipeline.process(audioData, {
    onInterim: (interim) => {
      send(ws, { type: 'stt:interim', ...interim });
    },
    onTranscript: (transcript) => {
      send(ws, { type: 'stt:final', ...transcript });
    },
    onToken: (token) => {
      send(ws, { type: 'llm:token', ...token });
    },
    onResponse: (response) => {
      send(ws, { type: 'llm:complete', text: response.text, ttft: response.ttft });
    },
    onAudioChunk: (chunk) => {
      // Send audio data as binary
      if (ws.readyState === ws.OPEN) {
        ws.send(chunk.data, { binary: true });
      }
    },
    onError: (error) => {
      send(ws, { type: 'pipeline:error', message: error.message });
    },
  });

  clientInfo.activeRequest = null;

  // Send pipeline result summary
  send(ws, {
    type: 'pipeline:complete',
    requestId: result.requestId,
    timing: result.timing,
    degraded: result.degraded,
    fallbacks: result.fallbacks,
    sttText: result.stt?.text,
    llmText: result.llm?.text,
    ttsUseClient: result.tts?.useClientTTS || false,
  });
}

/**
 * Handle JSON control messages.
 */
async function handleControlMessage(ws, clientInfo, message) {
  switch (message.type) {
    case 'pong':
      clientInfo.lastPing = Date.now();
      break;

    case 'cancel':
      if (clientInfo.activeRequest) {
        pipeline.cancelRequest(clientInfo.activeRequest);
        clientInfo.activeRequest = null;
        send(ws, { type: 'pipeline:cancelled' });
      }
      break;

    case 'text-input':
      // Handle text input (when mic is unavailable)
      await handleTextInput(ws, clientInfo, message.text);
      break;

    case 'set-fail-rates':
      pipeline.setFailRates(message.rates || {});
      send(ws, { type: 'config:updated', failRates: message.rates });
      break;

    case 'set-latencies':
      pipeline.setLatencies(message.latencies || {});
      send(ws, { type: 'config:updated', latencies: message.latencies });
      break;

    case 'force-circuit':
      try {
        const cb = circuits[message.circuit];
        if (cb) {
          cb.forceState(message.state);
          send(ws, { type: 'circuit:forced', circuit: message.circuit, state: message.state });
        }
      } catch (e) {
        send(ws, { type: 'error', message: e.message });
      }
      break;

    case 'get-health':
      send(ws, { type: 'health', data: healthMonitor.getHealth() });
      break;

    case 'get-metrics':
      send(ws, {
        type: 'metrics',
        latency: pipeline.latencyTracker.getSnapshot(),
        timeouts: pipeline.timeoutHandler.getMetrics(),
        circuits: Object.fromEntries(
          Object.entries(circuits).map(([k, v]) => [k, v.metrics])
        ),
      });
      break;

    default:
      log.warn(`Unknown message type: ${message.type}`);
  }
}

/**
 * Handle text input (for when microphone is not available).
 */
async function handleTextInput(ws, clientInfo, text) {
  if (clientInfo.activeRequest) {
    pipeline.cancelRequest(clientInfo.activeRequest);
  }

  // Create a dummy audio buffer and override STT
  const dummyAudio = Buffer.alloc(1024);

  // Temporarily patch STT to return the typed text
  const originalTranscribe = pipeline.stt.transcribe.bind(pipeline.stt);
  pipeline.stt.transcribe = async (audioData, options) => {
    await new Promise(r => setTimeout(r, 20)); // Minimal delay
    return { text, confidence: 1.0, duration: 20 };
  };

  await handleAudioMessage(ws, clientInfo, dummyAudio);

  // Restore original STT
  pipeline.stt.transcribe = originalTranscribe;
}

/**
 * Send JSON message to a client.
 */
function send(ws, data) {
  if (ws.readyState === ws.OPEN) {
    ws.send(JSON.stringify(data));
  }
}

// ─── Health Broadcast ────────────────────────────────────────
healthMonitor.startBroadcasting((health) => {
  const msg = JSON.stringify({ type: 'health', data: health });
  for (const [ws] of clients) {
    if (ws.readyState === ws.OPEN) {
      ws.send(msg);
    }
  }
});

// ─── Pipeline Events → Broadcast to all clients ─────────────
['pipeline:start', 'pipeline:complete', 'pipeline:error', 'pipeline:cancelled',
 'stage:start', 'stage:complete'].forEach(event => {
  pipeline.on(event, (data) => {
    const msg = JSON.stringify({ type: event, ...data });
    for (const [ws] of clients) {
      if (ws.readyState === ws.OPEN) {
        ws.send(msg);
      }
    }
  });
});

// ─── Graceful Shutdown ───────────────────────────────────────
function shutdown(signal) {
  log.info(`Received ${signal}, shutting down gracefully...`);

  // Stop accepting new connections
  wss.close(() => {
    log.info('WebSocket server closed');
  });

  // Cancel all active pipelines
  pipeline.cancelAll();
  healthMonitor.destroy();
  pipeline.destroy();

  // Close all client connections
  for (const [ws] of clients) {
    ws.close(1001, 'Server shutting down');
  }

  server.close(() => {
    log.info('HTTP server closed');
    process.exit(0);
  });

  // Force exit after 5s
  setTimeout(() => {
    log.error('Forced shutdown after timeout');
    process.exit(1);
  }, 5000).unref();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

// ─── Start Server ────────────────────────────────────────────
server.listen(config.server.port, config.server.host, () => {
  log.info(`🎙️  Real-Time Voice Assistant running at http://${config.server.host}:${config.server.port}`);
  log.info(`   Pipeline mode: ${config.pipeline.mode}`);
  log.info(`   WebSocket: ws://${config.server.host}:${config.server.port}/ws`);
  log.info(`   Health: http://${config.server.host}:${config.server.port}/health`);
});

module.exports = { app, server, wss };
