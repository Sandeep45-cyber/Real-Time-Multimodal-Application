const path = require('path');
require('dotenv').config({ path: path.resolve(__dirname, '../../.env') });

const config = {
  server: {
    port: parseInt(process.env.PORT || '3000', 10),
    host: process.env.HOST || '0.0.0.0',
  },

  pipeline: {
    mode: process.env.PIPELINE_MODE || 'simulated',
  },

  simulation: {
    sttLatency: parseInt(process.env.SIM_STT_LATENCY || '150', 10),
    llmTTFT: parseInt(process.env.SIM_LLM_TTFT || '250', 10),
    llmTokenDelay: parseInt(process.env.SIM_LLM_TOKEN_DELAY || '30', 10),
    ttsLatency: parseInt(process.env.SIM_TTS_LATENCY || '120', 10),
  },

  budget: {
    stt: parseInt(process.env.BUDGET_STT || '500', 10),
    llm: parseInt(process.env.BUDGET_LLM || '2000', 10),
    tts: parseInt(process.env.BUDGET_TTS || '1000', 10),
    network: parseInt(process.env.BUDGET_NETWORK || '200', 10),
    get total() {
      return this.stt + this.llm + this.tts + (this.network * 2);
    },
  },

  circuitBreaker: {
    failureThreshold: parseInt(process.env.CB_FAILURE_THRESHOLD || '5', 10),
    resetTimeout: parseInt(process.env.CB_RESET_TIMEOUT || '30000', 10),
    halfOpenMax: parseInt(process.env.CB_HALF_OPEN_MAX || '3', 10),
  },

  websocket: {
    heartbeatInterval: 15000,
    heartbeatTimeout: 30000,
    maxPayloadSize: 1024 * 1024, // 1MB
  },
};

module.exports = config;
