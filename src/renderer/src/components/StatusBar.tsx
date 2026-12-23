import type { DownloadMode, ProbeInfo, ProjectState, ToolchainInfo } from '../../../shared/types';

export interface StatusBarProps {
  project: ProjectState | null;
  toolchain: ToolchainInfo;
  mode: DownloadMode;
  status: string;
  busyBuild: boolean;
  busyDownload: boolean;
  probe: (ProbeInfo & { ok: boolean; errorCode?: string }) | null;
  deviceInfo: { flashKb: number; ramKb: number } | null;
  liveCheck: boolean;
  liveErrors: number;
  liveWarnings: number;
  onToggleLiveCheck: () => void;
}

export function StatusBar(props: StatusBarProps): React.JSX.Element {
  const { project, toolchain, mode, status, busyBuild, busyDownload, probe, deviceInfo, liveCheck, liveErrors, liveWarnings, onToggleLiveCheck } = props;
  return (
    <footer className="statusbar">
      <span className="status-item">
        <span className={`dot ${project ? 'ok' : ''}`} />
        {project ? project.data.name : '未打开工程'}
      </span>
      {project && (
        <span className="status-item">
          {project.data.device}
          {deviceInfo ? ` · Flash ${deviceInfo.flashKb}K / RAM ${deviceInfo.ramKb}K` : ''}
        </span>
      )}
      <span className="status-item" title={toolchain.gccBinDir ?? ''}>
        <span className={`dot ${toolchain.ok ? 'ok' : 'bad'}`} />
        {toolchain.ok ? `工具链就绪${toolchain.gccVersion ? ` · GCC ${toolchain.gccVersion.split(' ').slice(-1)[0] ?? ''}` : ''}` : '工具链未就绪'}
      </span>
      {probe && (
        <span className="status-item" title={probe.warnings.join('\n')}>
          <span className={`dot ${probe.ok ? 'ok' : 'bad'}`} />
          {probe.ok ? `目标 ${probe.matchedDevice ?? '未知'}（${probe.deviceId ?? '?'}）` : '未检测到目标'}
        </span>
      )}
      <span className="status-spacer" />
      <button
        type="button"
        className={`status-live ${liveCheck ? 'on' : ''} ${liveCheck && liveErrors ? 'has-error' : ''}`}
        title="实时语法检查：输入时调用 GCC -fsyntax-only 检查当前文件（约 0.5 秒防抖），错误以红色波浪线标出。点击开关；代码补全在输入时自动弹出，也可按 Ctrl+Space 手动触发。"
        onClick={onToggleLiveCheck}
      >
        {liveCheck
          ? liveErrors > 0
            ? `实时检查 · ${liveErrors} 错误${liveWarnings ? ` / ${liveWarnings} 警告` : ''}`
            : liveWarnings > 0
              ? `实时检查 · ${liveWarnings} 警告`
              : '实时检查 开'
          : '实时检查 关'}
      </button>
      <span className="status-item">{busyBuild ? '正在构建…' : busyDownload ? '正在下载…' : status}</span>
      <span className={`status-mode ${mode}`} title="当前下载模式（菜单 下载 或工具栏切换）">
        {mode === 'sram' ? 'SRAM 模式' : 'Flash 模式'}
      </span>
    </footer>
  );
}
