import type { DownloadMode } from '../../../shared/types';

export interface ToolbarProps {
  hasProject: boolean;
  mode: DownloadMode;
  busyBuild: boolean;
  busyDownload: boolean;
  pinoutOpen: boolean;
  assistantOpen: boolean;
  onAction: (action: string) => void;
}

export function Toolbar(props: ToolbarProps): React.JSX.Element {
  const { hasProject, mode, busyBuild, busyDownload, pinoutOpen, assistantOpen, onAction } = props;
  const dlLabel = busyDownload ? '下载中…' : `下载 (${mode === 'sram' ? 'SRAM' : 'Flash'})`;

  return (
    <div className="toolbar">
      <div className="tool-group">
        <button type="button" className="tool-btn" title="新建工程 (Ctrl+N)" onClick={() => onAction('new')}>
          <span className="ico">＋</span>新建
        </button>
        <button type="button" className="tool-btn" title="打开工程 (Ctrl+O)" onClick={() => onAction('open')}>
          <span className="ico">▤</span>打开
        </button>
        <button type="button" className="tool-btn" title="保存当前文件 (Ctrl+S)" disabled={!hasProject} onClick={() => onAction('save')}>
          <span className="ico">▣</span>保存
        </button>
      </div>

      <div className="tool-sep" />

      <div className="tool-group">
        <button type="button" className="tool-btn primary" title="构建当前模式 (F7)" disabled={!hasProject || busyBuild} onClick={() => onAction('build')}>
          <span className="ico">▶</span>构建
        </button>
        <button type="button" className="tool-btn" title="清理后完整构建 (Shift+F7)" disabled={!hasProject || busyBuild} onClick={() => onAction('rebuild')}>
          <span className="ico">↻</span>重新构建
        </button>
        <button type="button" className="tool-btn" title="删除 build 下的产物" disabled={!hasProject || busyBuild} onClick={() => onAction('clean')}>
          <span className="ico">⌫</span>清理
        </button>
        {busyBuild && (
          <button type="button" className="tool-btn danger" onClick={() => onAction('cancelBuild')}>
            <span className="ico">■</span>停止
          </button>
        )}
      </div>

      <div className="tool-sep" />

      <div className="tool-group">
        <div className="mode-switch" role="radiogroup" aria-label="下载模式">
          <button
            type="button"
            role="radio"
            aria-checked={mode === 'flash'}
            className={`mode-opt ${mode === 'flash' ? 'active flash' : ''}`}
            title="下载到内部 Flash（0x08000000），复位后从 Flash 运行"
            onClick={() => onAction('mode-flash')}
          >
            <span className="mode-dot" />
            Flash
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={mode === 'sram'}
            className={`mode-opt ${mode === 'sram' ? 'active sram' : ''}`}
            title="载入到 SRAM（0x20000000）直接运行，不写 Flash"
            onClick={() => onAction('mode-sram')}
          >
            <span className="mode-dot" />
            SRAM
          </button>
        </div>
        <button type="button" className="tool-btn accent" title="按当前模式下载到目标板 (F8)" disabled={!hasProject || busyDownload} onClick={() => onAction('download')}>
          <span className="ico">⇩</span>
          {dlLabel}
        </button>
        <button type="button" className="tool-btn" title="读取 DPIDR 与 DBGMCU 设备 ID，识别芯片" disabled={!hasProject || busyDownload} onClick={() => onAction('probe')}>
          <span className="ico">◎</span>探测
        </button>
      </div>

      <div className="tool-spacer" />

      <button
        type="button"
        className={`tool-btn ${pinoutOpen ? 'active' : ''}`}
        title="图形化引脚配置（像 CubeMX 一样点击芯片引脚生成初始化代码）"
        disabled={!hasProject}
        onClick={() => onAction(pinoutOpen ? 'code' : 'pinout')}
      >
        <span className="ico">▦</span>引脚配置
      </button>
      <button
        type="button"
        className={`tool-btn ${assistantOpen ? 'active' : ''}`}
        title="AI 助手（调用大模型问答、生成代码，可携带当前工程/文件上下文）"
        disabled={!hasProject}
        onClick={() => onAction('assistant')}
      >
        <span className="ico">✦</span>AI 助手
      </button>
      <button type="button" className="tool-btn" title="工程选项" disabled={!hasProject} onClick={() => onAction('options')}>
        <span className="ico">⚙</span>工程选项
      </button>
    </div>
  );
}
