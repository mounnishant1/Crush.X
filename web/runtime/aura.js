/**
 * AURA-X unified runtime - application client.
 *
 * This talks to the real AURA-X server (`aurax/serving/server.py`) and obeys its
 * policy rather than re-implementing or inventing it:
 *
 *   - the release gates come from the server, and are shown, not overridden;
 *   - a route prediction is a *proposal*; nothing is executed because a label
 *     was predicted. Writes need an approval the user produced;
 *   - when the server is unreachable or has nothing to say, the client reports
 *     `offline`/`abstained`. It never fabricates an answer or an action result.
 */

export class AuraUnavailable extends Error {}

export class AuraClient {
  constructor({
    baseUrl = '',
    fetchImpl = globalThis.fetch?.bind(globalThis),
    timeoutMs = 8000,
    accountId = 'local',
  } = {}) {
    this.baseUrl = String(baseUrl || '').replace(/\/$/, '');
    this.fetch = fetchImpl;
    this.timeoutMs = timeoutMs;
    this.accountId = accountId;
    this.gates = { production_qualified: false, execution_authorized: false, auto_promote: false };
    this.health = null;
    this.lastError = null;
  }

  get configured() {
    return Boolean(this.baseUrl) && typeof this.fetch === 'function';
  }

  async _request(path, { method = 'GET', body = null } = {}) {
    if (!this.configured) throw new AuraUnavailable('no AURA-X endpoint configured');
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : null;
    try {
      const response = await this.fetch(`${this.baseUrl}${path}`, {
        method,
        headers: body ? { 'Content-Type': 'application/json' } : undefined,
        body: body ? JSON.stringify(body) : undefined,
        signal: controller?.signal,
      });
      const text = await response.text();
      const data = text ? JSON.parse(text) : {};
      if (!response.ok) {
        const error = new AuraUnavailable(data?.error || `http_${response.status}`);
        error.status = response.status;
        error.data = data;
        throw error;
      }
      return data;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Health probe; also the authoritative source of the release gates. */
  async connect() {
    try {
      const data = await this._request('/health');
      this.health = data;
      this.gates = { ...this.gates, ...(data.gates || {}) };
      this.lastError = null;
      return { ok: true, ...data, gates: this.gates };
    } catch (error) {
      this.lastError = String(error?.message || error);
      return { ok: false, status: 'offline', error: this.lastError, gates: this.gates };
    }
  }

  /** Route a request. Never executes anything, even at tier "accept". */
  async route(text) {
    const data = await this._request('/v1/route', { method: 'POST', body: { text } });
    const route = data.route || {};
    return {
      tier: route.tier,
      abstain: Boolean(route.abstain),
      capability: route.capability?.label || null,
      capabilityAvailable: route.capability_available,
      confidence: route.capability?.confidence ?? null,
      agent: route.agent?.label || null,
      // A prediction is advisory: this field is always false.
      authorizesExecution: false,
      runId: route.run_id || null,
    };
  }

  /**
   * Ask AURA-X. Approvals must already exist on the user's side; this method
   * refuses to manufacture one, and refuses to run without a real endpoint.
   */
  async chat({ text, approvals = [], dryRun = false, consentScopes = [] } = {}) {
    if (!text || !String(text).trim()) throw new AuraUnavailable('empty request');
    const forged = approvals.filter((a) => a && a.channel && !['user', 'user_ui_explicit'].includes(a.channel));
    if (forged.length) {
      throw new AuraUnavailable('refused: approvals must come from the user, not from the client');
    }
    const payload = {
      text: String(text),
      account_id: this.accountId,
      dry_run: Boolean(dryRun),
      approvals: approvals.map((a) => ({
        capability_id: a.capabilityId || a.capability_id,
        action_digest: a.actionDigest || a.action_digest,
        channel: 'user_ui_explicit',
        granted_by: 'user',
        note: a.note || '',
      })),
      consent_scopes: consentScopes,
    };
    const data = await this._request('/v1/chat', { method: 'POST', body: payload });
    const response = data.response || {};
    return {
      status: response.status,
      message: response.message,
      capability: response.capability,
      agent: response.agent,
      executed: response.executed || [],
      proposedAction: response.proposed_action || null,
      // The app decides what to surface; it must never claim an action ran when
      // the server did not say so.
      claimsExecution: (response.executed || []).length > 0,
    };
  }

  /** Explain a failure in user language without inventing a cause. */
  explain(error) {
    const status = error?.status;
    if (status === 403) return 'AURA-X refused that action: approvals must come from you, not automatically.';
    if (status === 429) return 'AURA-X is busy right now (rate limited). Try again in a moment.';
    if (status === 400) return 'AURA-X could not read that request.';
    if (status >= 500) return 'AURA-X hit an internal error. Nothing was executed.';
    if (String(error?.message) === 'no AURA-X endpoint configured') {
      return 'AURA-X is not connected in this build. Set the endpoint to enable it.';
    }
    return 'AURA-X is unreachable right now. Your work is safe locally; nothing was executed.';
  }

  diagnostics() {
    return {
      configured: this.configured,
      baseUrl: this.baseUrl || null,
      connected: Boolean(this.health),
      runId: this.health?.run_id || null,
      gates: this.gates,
      lastError: this.lastError,
    };
  }
}

/**
 * Local assistant surface used when no server is configured.
 *
 * It answers only what the app itself can verify: which screens exist, how to
 * reach them, and what a screen does. It performs no actions and produces no
 * model output, so nothing here can be mistaken for a trained model.
 */
export class LocalHelp {
  constructor(routes = {}) {
    this.routes = routes;
  }

  answer(text) {
    const query = String(text || '').toLowerCase();
    const match = Object.entries(this.routes).find(([screen, meta]) =>
      query.includes(screen) || (meta.keywords || []).some((k) => query.includes(k)));
    if (!match) {
      return {
        ok: false,
        abstained: true,
        message: 'AURA-X is not connected. I can only describe this app\'s own screens while offline.',
      };
    }
    const [screen, meta] = match;
    return {
      ok: true,
      screen,
      message: `${meta.label}: ${meta.description}`,
      action: null,
    };
  }
}
