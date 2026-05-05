/**
 * WebSocketManager — Resilient WebSocket client with auto-reconnection.
 *
 * Handles:
 *   - Automatic reconnection with exponential backoff
 *   - Heartbeat / ping-pong for connection health
 *   - Binary (audio) and JSON (control) message routing
 *   - Connection state tracking
 */
class WebSocketManager {
  constructor(url) {
    this.url = url;
    this.ws = null;
    this.isConnected = false;
    this.clientId = null;

    // Reconnection settings
    this._reconnectAttempts = 0;
    this._maxReconnectAttempts = 10;
    this._baseReconnectDelay = 1000;
    this._maxReconnectDelay = 30000;
    this._reconnectTimer = null;
    this._intentionalClose = false;

    // Heartbeat
    this._heartbeatTimer = null;
    this._lastPong = Date.now();

    // Message handlers
    this._handlers = new Map();
    this._binaryHandler = null;

    // Connection state callback
    this.onConnectionChange = null;
  }

  /**
   * Connect to the WebSocket server.
   */
  connect() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) return;

    this._intentionalClose = false;

    try {
      this.ws = new WebSocket(this.url);
      this.ws.binaryType = 'arraybuffer';

      this.ws.onopen = () => {
        console.log('[WS] Connected');
        this.isConnected = true;
        this._reconnectAttempts = 0;
        this.onConnectionChange?.(true);
      };

      this.ws.onmessage = (event) => {
        if (event.data instanceof ArrayBuffer) {
          // Binary message (audio chunk from server)
          this._binaryHandler?.(event.data);
        } else {
          // JSON control message
          try {
            const message = JSON.parse(event.data);
            this._handleMessage(message);
          } catch (e) {
            console.warn('[WS] Invalid JSON:', e);
          }
        }
      };

      this.ws.onclose = (event) => {
        console.log(`[WS] Closed: code=${event.code} reason=${event.reason}`);
        this.isConnected = false;
        this.onConnectionChange?.(false);
        this._stopHeartbeat();

        if (!this._intentionalClose) {
          this._scheduleReconnect();
        }
      };

      this.ws.onerror = (error) => {
        console.error('[WS] Error:', error);
      };
    } catch (error) {
      console.error('[WS] Connection failed:', error);
      this._scheduleReconnect();
    }
  }

  /**
   * Disconnect intentionally.
   */
  disconnect() {
    this._intentionalClose = true;
    this._stopHeartbeat();
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close(1000, 'Client disconnect');
      this.ws = null;
    }
    this.isConnected = false;
    this.onConnectionChange?.(false);
  }

  /**
   * Send a JSON control message.
   */
  send(data) {
    if (!this.isConnected || !this.ws) return false;
    try {
      this.ws.send(JSON.stringify(data));
      return true;
    } catch (e) {
      console.warn('[WS] Send failed:', e);
      return false;
    }
  }

  /**
   * Send binary data (audio).
   */
  sendBinary(data) {
    if (!this.isConnected || !this.ws) return false;

    // Check buffer pressure (backpressure management)
    if (this.ws.bufferedAmount > 1024 * 512) {
      console.warn('[WS] Backpressure: dropping audio frame');
      return false;
    }

    try {
      this.ws.send(data);
      return true;
    } catch (e) {
      console.warn('[WS] Binary send failed:', e);
      return false;
    }
  }

  /**
   * Register a handler for a specific message type.
   */
  on(type, handler) {
    if (!this._handlers.has(type)) {
      this._handlers.set(type, []);
    }
    this._handlers.get(type).push(handler);
  }

  /**
   * Register handler for binary messages.
   */
  onBinary(handler) {
    this._binaryHandler = handler;
  }

  /**
   * Route incoming JSON messages to registered handlers.
   */
  _handleMessage(message) {
    const { type, ...data } = message;

    // Handle built-in messages
    switch (type) {
      case 'connected':
        this.clientId = data.clientId;
        console.log(`[WS] Assigned clientId: ${this.clientId?.slice(0, 8)}`);
        this._startHeartbeat();
        break;

      case 'ping':
        this.send({ type: 'pong' });
        this._lastPong = Date.now();
        break;
    }

    // Dispatch to registered handlers
    const handlers = this._handlers.get(type);
    if (handlers) {
      handlers.forEach(h => h(data));
    }

    // Wildcard handler (for debugging)
    const wildcardHandlers = this._handlers.get('*');
    if (wildcardHandlers) {
      wildcardHandlers.forEach(h => h({ type, ...data }));
    }
  }

  /**
   * Auto-reconnect with exponential backoff + jitter.
   */
  _scheduleReconnect() {
    if (this._reconnectAttempts >= this._maxReconnectAttempts) {
      console.error('[WS] Max reconnect attempts reached');
      return;
    }

    const delay = Math.min(
      this._baseReconnectDelay * Math.pow(2, this._reconnectAttempts),
      this._maxReconnectDelay
    );
    const jitter = delay * 0.3 * Math.random();
    const totalDelay = Math.round(delay + jitter);

    this._reconnectAttempts++;
    console.log(`[WS] Reconnecting in ${totalDelay}ms (attempt ${this._reconnectAttempts})`);

    this._reconnectTimer = setTimeout(() => {
      this.connect();
    }, totalDelay);
  }

  /**
   * Start heartbeat monitoring.
   */
  _startHeartbeat() {
    this._stopHeartbeat();
    this._heartbeatTimer = setInterval(() => {
      if (Date.now() - this._lastPong > 45000) {
        console.warn('[WS] Heartbeat timeout, reconnecting');
        this.ws?.close();
      }
    }, 15000);
  }

  _stopHeartbeat() {
    if (this._heartbeatTimer) {
      clearInterval(this._heartbeatTimer);
      this._heartbeatTimer = null;
    }
  }

  destroy() {
    this.disconnect();
    this._handlers.clear();
    this._binaryHandler = null;
  }
}
