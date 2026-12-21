import { Component } from 'react';

/** Keeps a crash in one panel from blanking the whole match centre. */
export class ErrorBoundary extends Component {
  state = { error: null };

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    console.error('panel crashed', error);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div className="card" role="alert">
        <div className="empty">
          <div className="big" aria-hidden="true">🩹</div>
          <p>This section hit a problem. The live score keeps running.</p>
          <button className="btn primary" onClick={() => this.setState({ error: null })}>
            Reload section
          </button>
        </div>
      </div>
    );
  }
}
