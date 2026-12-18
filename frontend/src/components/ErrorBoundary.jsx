import React from 'react';

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { failed: false };
  }

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (this.state.failed) {
      return <main className="auth-page" role="alert">
        <section className="auth-card">
          <h1>Something went wrong</h1>
          <p className="auth-description">The page could not be displayed. Reload to try again.</p>
          <button className="primary-button full-width" onClick={() => window.location.reload()}>Reload page</button>
        </section>
      </main>;
    }
    return this.props.children;
  }
}
