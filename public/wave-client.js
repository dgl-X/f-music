/** One pending command survives retries. Responses belong to the current account/mode generation. */
export class WaveClient {
  constructor(api, operationId = () => crypto.randomUUID()) {
    this.api = api;
    this.operationId = operationId;
    this.reset();
  }

  reset() {
    this.generation = (this.generation || 0) + 1;
    this.session = null;
    this.pending = null;
    this.inFlight = null;
  }

  accept(session, generation) {
    if (generation !== this.generation) return null;
    if (this.session?.id === session.id && this.session.revision > session.revision) return this.session;
    this.session = session;
    return session;
  }

  async restore(id) {
    const generation = this.generation;
    const { session } = await this.api(`/api/v1/wave/sessions/${encodeURIComponent(id)}`);
    return this.accept(session, generation);
  }

  start(source) {
    if (this.inFlight) {
      if (this.pending?.kind === 'create' && this.pending.body.source === source) return this.inFlight;
      return Promise.reject(new Error('Дождись завершения переключения'));
    }
    if (this.pending?.kind !== 'create' || this.pending.body.source !== source) {
      this.reset();
      this.pending = { kind: 'create', path: '/api/v1/wave/sessions', body: { source, operation_id: this.operationId() } };
    }
    return this.send();
  }

  move(action) {
    if (this.inFlight) return this.inFlight;
    if (!this.session) return Promise.resolve(null);
    if (this.pending && this.pending.body.action !== action) {
      return Promise.reject(new Error('Повтори предыдущую команду после восстановления соединения'));
    }
    this.pending ||= {
      kind: 'move', path: `/api/v1/wave/sessions/${this.session.id}/move`,
      body: { action, revision: this.session.revision, operation_id: this.operationId() },
    };
    return this.send();
  }

  send() {
    const generation = this.generation, command = this.pending;
    const request = this.api(command.path, { method: 'POST', body: JSON.stringify(command.body) })
      .then(({ session }) => {
        if (generation !== this.generation) return null;
        this.pending = null;
        return this.accept(session, generation);
      }).catch(error => {
        if (generation !== this.generation) return null;
        if (error.status === 409 && error.session) {
          this.pending = null;
          return this.accept(error.session, generation);
        }
        if (error.status >= 400 && error.status < 500) this.pending = null;
        throw error;
      }).finally(() => {
        if (generation === this.generation) this.inFlight = null;
      });
    this.inFlight = request;
    return request;
  }
}
