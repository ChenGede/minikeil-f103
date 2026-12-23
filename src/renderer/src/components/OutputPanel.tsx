import { useEffect, useMemo, useRef } from 'react';
import type { Diagnostic } from '../../../shared/types';
import type { BottomTab, ProgressState } from '../types';
import { countDiagnostics } from '../types';

export interface OutputPanelProps {
  tab: BottomTab;
  onTab: (tab: BottomTab) => void;
  buildLines: string[];
  downloadLines: string[];
  diagnostics: Diagnostic[];
  progress: ProgressState | null;
  busyDownload: boolean;
  onProblemClick: (d: Diagnostic) => void;
  onClear: (which: 'build' | 'download') => void;
  onCancelDownload: () => void;
}

export function OutputPanel(props: OutputPanelProps): React.JSX.Element {
  const { tab, onTab, buildLines, downloadLines, diagnostics, progress, busyDownload, onProblemClick, onClear, onCancelDownload } = props;
  const logRef = useRef<HTMLDivElement>(null);
  const counts = useMemo(() => countDiagnostics(diagnostics), [diagnostics]);
  const lines = tab === 'download' ? downloadLines : buildLines;

  useEffect(() => {
    if (logRef.current) logRef.current.scrollTop = logRef.current.scrollHeight;
  }, [lines.length, tab]);

  return (
    <section className="output-panel">
      <div className="output-tabs">
        <button type="button" className={`output-tab ${tab === 'build' ? 'active' : ''}`} onClick={() => onTab('build')}>
          构建输出
        </button>
        <button type="button" className={`output-tab ${tab === 'problems' ? 'active' : ''}`} onClick={() => onTab('problems')}>
          问题
          {counts.errors > 0 && <span className="pill pill-error">{counts.errors}</span>}
          {counts.warnings > 0 && <span className="pill pill-warn">{counts.warnings}</span>}
        </button>
        <button type="button" className={`output-tab ${tab === 'download' ? 'active' : ''}`} onClick={() => onTab('download')}>
          下载日志
          {busyDownload && <span className="pill pill-info">进行中</span>}
        </button>
        <div className="output-spacer" />

        {progress && tab === 'download' && (
          <div className="progress-wrap" title={progress.message}>
            <div className="progress-track">
              <div className={`progress-bar ${progress.mode}`} style={{ width: `${Math.max(2, Math.min(100, progress.percent))}%` }} />
            </div>
            <span className="progress-text">
              {progress.percent}% {progress.message}
            </span>
          </div>
        )}
        {busyDownload && tab === 'download' && (
          <button type="button" className="small-btn danger" onClick={onCancelDownload}>
            停止下载
          </button>
        )}
        {(tab === 'build' || tab === 'download') && (
          <button type="button" className="small-btn" onClick={() => onClear(tab)}>
            清空
          </button>
        )}
      </div>

      {tab === 'problems' ? (
        <div className="problems-list">
          {diagnostics.length === 0 && <div className="empty-hint">暂无问题。构建后的错误与警告会显示在这里，点击可跳转到对应行。</div>}
          {diagnostics.map((d, i) => (
            <button
              key={i}
              type="button"
              className={`problem-row ${d.severity}`}
              title={d.file ? '点击跳转' : undefined}
              onClick={() => d.file && onProblemClick(d)}
            >
              <span className={`problem-icon ${d.severity}`}>{d.severity === 'error' ? '✕' : d.severity === 'warning' ? '▲' : 'ℹ'}</span>
              <span className="problem-msg">{d.message}</span>
              <span className="problem-loc">
                {d.file ? `${d.file}${d.line ? `:${d.line}` : ''}${d.column ? `:${d.column}` : ''}` : '链接器'}
              </span>
            </button>
          ))}
        </div>
      ) : (
        <div className="log-view" ref={logRef}>
          {lines.length === 0 && <div className="empty-hint">{tab === 'download' ? '还没有下载记录。选择 Flash 或 SRAM 模式后点击“下载”。' : '还没有构建输出。按 F7 或点击“构建”。'}</div>}
          {lines.map((line, i) => (
            <div key={i} className={`log-line ${/error:|错误[:：]|失败/.test(line) ? 'err' : /warning:|提示[:：]/.test(line) ? 'warn' : /====|^\[ld |^\[gcc\]/.test(line) ? 'info' : ''}`}>
              {line}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
