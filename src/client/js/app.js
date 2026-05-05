/**
 * App — Main application controller.
 *
 * Initializes all modules, binds UI events, and manages
 * the application state machine.
 */
(function () {
  'use strict';

  // ─── State ──────────────────────────────────────────────────
  const state = {
    connected: false,
    recording: false,
    processing: false,
    micAvailable: false,
    messageCount: 0,
  };

  // ─── Module Instances ───────────────────────────────────────
  const wsUrl = `ws://${location.host}/ws`;
  const ws = new WebSocketManager(wsUrl);
  const audioCapture = new AudioCapture();
  const audioPlayback = new AudioPlayback();
  const latencyDashboard = new LatencyDashboard();
  const degradationUI = new DegradationUI();

  const inputVisualizer = new WaveformVisualizer(
    document.getElementById('input-waveform'),
    { color: '#6366f1', glowColor: 'rgba(99, 102, 241, 0.3)' }
  );

  const outputVisualizer = new WaveformVisualizer(
    document.getElementById('output-waveform'),
    { color: '#8b5cf6', glowColor: 'rgba(139, 92, 246, 0.3)' }
  );

  // ─── DOM Elements ──────────────────────────────────────────
  const btnRecord = document.getElementById('btn-record');
  const voiceStatus = document.getElementById('voice-status');
  const voiceModeBadge = document.getElementById('voice-mode-badge');
  const textInput = document.getElementById('text-input');
  const btnSend = document.getElementById('btn-send');
  const conversationList = document.getElementById('conversation-list');
  const emptyConversation = document.getElementById('empty-conversation');
  const messageCountBadge = document.getElementById('message-count');
  const statusDot = document.getElementById('status-dot');
  const connectionLabel = document.getElementById('connection-label');

  // Chaos controls
  const chaosSttSlider = document.getElementById('chaos-stt');
  const chaosLlmSlider = document.getElementById('chaos-llm');
  const chaosTtsSlider = document.getElementById('chaos-tts');
  const chaosSttValue = document.getElementById('chaos-stt-value');
  const chaosLlmValue = document.getElementById('chaos-llm-value');
  const chaosTtsValue = document.getElementById('chaos-tts-value');

  // ─── Initialize ─────────────────────────────────────────────
  async function init() {
    // Initialize audio playback
    audioPlayback.initialize();
    outputVisualizer.setAnalyser(audioPlayback.getAnalyser());

    // Initialize microphone
    state.micAvailable = await audioCapture.initialize();
    if (state.micAvailable) {
      inputVisualizer.setAnalyser(audioCapture.getAnalyser());
      voiceStatus.innerHTML = 'Press the button or type below to interact';
    } else {
      voiceStatus.innerHTML = '<strong style="color: var(--color-warning)">⚠️ Mic unavailable</strong> — use text input below';
      btnRecord.style.opacity = '0.5';
      btnRecord.title = 'Microphone not available';
    }

    // Start visualizers
    inputVisualizer.start();
    outputVisualizer.start();

    // Set up WebSocket
    setupWebSocket();

    // Bind UI events
    bindEvents();

    // Connect
    ws.connect();
  }

  // ─── WebSocket Setup ────────────────────────────────────────
  function setupWebSocket() {
    ws.onConnectionChange = (connected) => {
      state.connected = connected;
      statusDot.className = connected ? 'status-dot connected' : 'status-dot';
      connectionLabel.textContent = connected ? 'Connected' : 'Disconnected';

      if (connected) {
        degradationUI.showToast('🔗 Connected to server', 'success', 2000);
      } else {
        degradationUI.showToast('⚡ Connection lost — reconnecting...', 'warning');
      }
    };

    // Handle initial config
    ws.on('connected', (data) => {
      if (data.config?.budget) {
        latencyDashboard.setBudget(data.config.budget);
      }
    });

    // ── Pipeline Events ──────────────────────────────────────
    ws.on('stage:start', (data) => {
      latencyDashboard.setActiveStage(data.stage);
    });

    ws.on('stage:complete', (data) => {
      if (data.timing?.latency != null) {
        latencyDashboard.completeStage(data.stage, data.timing.latency);
      }
    });

    ws.on('pipeline:start', () => {
      state.processing = true;
      voiceModeBadge.textContent = 'PROCESSING';
      voiceModeBadge.className = 'card-badge badge-warning';
      latencyDashboard.reset();
      latencyDashboard.setActiveStage('capture');
    });

    ws.on('pipeline:complete', (data) => {
      state.processing = false;
      voiceModeBadge.textContent = 'READY';
      voiceModeBadge.className = 'card-badge badge-info';

      // Update latency dashboard
      if (data.timing) {
        latencyDashboard.updateFromResult(data.timing);
      }

      // Add assistant message
      if (data.llmText) {
        addMessage('assistant', data.llmText, data.timing);
      }

      // Handle degradation
      if (data.degraded) {
        degradationUI.showToast(
          `⚠️ Response used fallbacks: ${data.fallbacks.join(', ').toUpperCase()}`,
          'warning'
        );
      }

      // Use client-side TTS if server TTS fell back
      if (data.ttsUseClient && data.llmText) {
        audioPlayback.speakWithBrowserTTS(data.llmText);
      }
    });

    ws.on('pipeline:error', (data) => {
      state.processing = false;
      voiceModeBadge.textContent = 'ERROR';
      voiceModeBadge.className = 'card-badge badge-critical';
      degradationUI.showToast(`❌ Pipeline error: ${data.message}`, 'error');

      setTimeout(() => {
        voiceModeBadge.textContent = 'READY';
        voiceModeBadge.className = 'card-badge badge-info';
      }, 3000);
    });

    // ── STT Events ───────────────────────────────────────────
    ws.on('stt:interim', (data) => {
      updateStreamingMessage('user', data.text, true);
    });

    ws.on('stt:final', (data) => {
      finalizeStreamingMessage('user', data.text, data.confidence);
    });

    // ── LLM Events ───────────────────────────────────────────
    ws.on('llm:token', (data) => {
      updateStreamingMessage('assistant', data.text, !data.isLast);
    });

    // ── Health Events ────────────────────────────────────────
    ws.on('health', (data) => {
      if (data.data) {
        degradationUI.updateFromHealth(data.data);

        // Update latency percentiles
        if (data.data.latency) {
          latencyDashboard.updatePercentiles(data.data.latency);
        }
      }
    });

    // ── Binary (Audio) ───────────────────────────────────────
    ws.onBinary((data) => {
      audioPlayback.playChunk(data);
    });

    // ── Metrics ──────────────────────────────────────────────
    ws.on('metrics', (data) => {
      if (data.latency) {
        latencyDashboard.updatePercentiles(data.latency);
      }
    });

    // Config updates
    ws.on('config:updated', () => {
      degradationUI.showToast('⚙️ Configuration updated', 'info', 2000);
    });

    ws.on('circuit:forced', (data) => {
      degradationUI.showToast(`⚡ Circuit '${data.circuit}' forced to ${data.state}`, 'warning');
    });
  }

  // ─── UI Event Binding ───────────────────────────────────────
  function bindEvents() {
    // Record button
    btnRecord.addEventListener('click', toggleRecording);

    // Text input
    textInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        sendTextMessage();
      }
    });
    btnSend.addEventListener('click', sendTextMessage);

    // Audio capture callbacks 
    audioCapture.onAudioData = (pcm) => {
      const int16 = AudioCapture.float32ToInt16(pcm);
      ws.sendBinary(int16.buffer);
    };

    audioCapture.onVADStateChange = (vadState) => {
      if (vadState === 'speaking') {
        voiceStatus.innerHTML = '<strong style="color: var(--color-healthy)">🗣️ Speaking...</strong>';
      } else {
        voiceStatus.innerHTML = 'Processing...';
        // When user stops speaking, stop recording after a short delay
        setTimeout(() => {
          if (state.recording) {
            stopRecording();
            // Send the audio for processing
            ws.sendBinary(new ArrayBuffer(1024));
          }
        }, 200);
      }
    };

    audioCapture.onLevelChange = (level) => {
      inputVisualizer.setLevel(level);
    };

    // Chaos sliders
    chaosSttSlider.addEventListener('input', () => {
      chaosSttValue.textContent = chaosSttSlider.value + '%';
    });
    chaosLlmSlider.addEventListener('input', () => {
      chaosLlmValue.textContent = chaosLlmSlider.value + '%';
    });
    chaosTtsSlider.addEventListener('input', () => {
      chaosTtsValue.textContent = chaosTtsSlider.value + '%';
    });

    // Chaos buttons
    document.getElementById('btn-apply-chaos').addEventListener('click', () => {
      ws.send({
        type: 'set-fail-rates',
        rates: {
          stt: parseInt(chaosSttSlider.value) / 100,
          llm: parseInt(chaosLlmSlider.value) / 100,
          tts: parseInt(chaosTtsSlider.value) / 100,
        },
      });
    });

    document.getElementById('btn-reset-chaos').addEventListener('click', () => {
      chaosSttSlider.value = 0;
      chaosLlmSlider.value = 0;
      chaosTtsSlider.value = 0;
      chaosSttValue.textContent = '0%';
      chaosLlmValue.textContent = '0%';
      chaosTtsValue.textContent = '0%';
      ws.send({ type: 'set-fail-rates', rates: { stt: 0, llm: 0, tts: 0 } });
    });

    document.getElementById('btn-trip-all').addEventListener('click', () => {
      ['stt', 'llm', 'tts'].forEach(circuit => {
        ws.send({ type: 'force-circuit', circuit, state: 'OPEN' });
      });
    });

    document.getElementById('btn-close-all').addEventListener('click', () => {
      ['stt', 'llm', 'tts'].forEach(circuit => {
        ws.send({ type: 'force-circuit', circuit, state: 'CLOSED' });
      });
    });

    // Keyboard shortcut: Space to record
    document.addEventListener('keydown', (e) => {
      if (e.code === 'Space' && e.target === document.body) {
        e.preventDefault();
        toggleRecording();
      }
    });
  }

  // ─── Recording ──────────────────────────────────────────────
  function toggleRecording() {
    if (!state.micAvailable) {
      degradationUI.showToast('🎙️ Microphone not available — use text input', 'warning');
      textInput.focus();
      return;
    }

    if (state.recording) {
      stopRecording();
      // Send a final audio chunk to trigger processing
      ws.sendBinary(new ArrayBuffer(1024));
    } else {
      startRecording();
    }
  }

  function startRecording() {
    state.recording = true;
    btnRecord.classList.add('recording');
    voiceModeBadge.textContent = 'LISTENING';
    voiceModeBadge.className = 'card-badge badge-critical';
    voiceStatus.innerHTML = '<strong style="color: var(--color-critical)">🔴 Listening...</strong>';

    audioCapture.start();

    // Stop playback if assistant is speaking (barge-in)
    if (audioPlayback.isPlaying) {
      audioPlayback.stop();
      ws.send({ type: 'cancel' });
    }
  }

  function stopRecording() {
    state.recording = false;
    btnRecord.classList.remove('recording');
    voiceModeBadge.textContent = 'PROCESSING';
    voiceModeBadge.className = 'card-badge badge-warning';
    voiceStatus.innerHTML = 'Processing...';

    audioCapture.stop();
  }

  // ─── Text Input ─────────────────────────────────────────────
  function sendTextMessage() {
    const text = textInput.value.trim();
    if (!text || !state.connected) return;

    textInput.value = '';

    // Add user message immediately
    addMessage('user', text);

    // Send to server
    ws.send({ type: 'text-input', text });

    voiceModeBadge.textContent = 'PROCESSING';
    voiceModeBadge.className = 'card-badge badge-warning';
  }

  // ─── Conversation Management ────────────────────────────────
  let _streamingMessageEl = null;
  let _streamingRole = null;

  function addMessage(role, text, timing) {
    // Remove empty state
    if (emptyConversation) {
      emptyConversation.style.display = 'none';
    }

    const msg = document.createElement('div');
    msg.className = `message ${role}`;

    const avatar = role === 'user' ? '👤' : '🤖';
    const roleName = role === 'user' ? 'You' : 'Assistant';

    let metaHTML = '';
    if (timing?.e2eLatency) {
      metaHTML = `<div class="message-meta">⏱️ ${Math.round(timing.e2eLatency)}ms e2e`;
      if (timing.stages) {
        const parts = [];
        for (const [stage, data] of Object.entries(timing.stages)) {
          if (data.latency != null) {
            const flag = data.overBudget ? ' ⚠️' : '';
            parts.push(`${stage}: ${Math.round(data.latency)}ms${flag}`);
          }
        }
        metaHTML += ` · ${parts.join(' · ')}`;
      }
      metaHTML += '</div>';
    }

    msg.innerHTML = `
      <div class="message-avatar">${avatar}</div>
      <div class="message-content">
        <div class="message-role">${roleName}</div>
        <div class="message-text">${escapeHtml(text)}</div>
        ${metaHTML}
      </div>
    `;

    conversationList.appendChild(msg);
    conversationList.scrollTop = conversationList.scrollHeight;

    state.messageCount++;
    messageCountBadge.textContent = `${state.messageCount} messages`;
  }

  function updateStreamingMessage(role, text, isStreaming) {
    if (_streamingRole !== role) {
      _streamingMessageEl = null;
    }

    if (!_streamingMessageEl) {
      // Remove empty state
      if (emptyConversation) {
        emptyConversation.style.display = 'none';
      }

      _streamingRole = role;
      _streamingMessageEl = document.createElement('div');
      _streamingMessageEl.className = `message ${role}`;

      const avatar = role === 'user' ? '👤' : '🤖';
      const roleName = role === 'user' ? 'You' : 'Assistant';

      _streamingMessageEl.innerHTML = `
        <div class="message-avatar">${avatar}</div>
        <div class="message-content">
          <div class="message-role">${roleName}</div>
          <div class="message-text streaming"></div>
        </div>
      `;

      conversationList.appendChild(_streamingMessageEl);
    }

    const textEl = _streamingMessageEl.querySelector('.message-text');
    textEl.textContent = text;
    if (!isStreaming) {
      textEl.classList.remove('streaming');
    }

    conversationList.scrollTop = conversationList.scrollHeight;
  }

  function finalizeStreamingMessage(role, text, confidence) {
    if (_streamingMessageEl && _streamingRole === role) {
      const textEl = _streamingMessageEl.querySelector('.message-text');
      textEl.textContent = text;
      textEl.classList.remove('streaming');

      if (confidence != null) {
        const metaEl = document.createElement('div');
        metaEl.className = 'message-meta';
        metaEl.textContent = `Confidence: ${(confidence * 100).toFixed(0)}%`;
        _streamingMessageEl.querySelector('.message-content').appendChild(metaEl);
      }

      state.messageCount++;
      messageCountBadge.textContent = `${state.messageCount} messages`;
    }

    _streamingMessageEl = null;
    _streamingRole = null;
  }

  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text;
    return div.innerHTML;
  }

  // ─── Start App ──────────────────────────────────────────────
  document.addEventListener('DOMContentLoaded', init);

  // Request metrics periodically
  setInterval(() => {
    if (state.connected) {
      ws.send({ type: 'get-metrics' });
    }
  }, 5000);
})();
