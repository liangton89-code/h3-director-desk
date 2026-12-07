import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import "./styles.css";
import "./assetsCanvas.css";

/** 渲染期出错时给出可读信息，而不是一片黑屏 */
class CrashGuard extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div className="crash">
          <h2>界面挂了</h2>
          <pre>{this.state.error.message}</pre>
          <button className="btn" onClick={() => window.location.reload()}>
            重新加载
          </button>
          <div className="crash-hint">按 F12 打开控制台能看到完整堆栈</div>
        </div>
      );
    }
    return this.props.children;
  }
}

ReactDOM.createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <CrashGuard>
      <App />
    </CrashGuard>
  </React.StrictMode>
);
