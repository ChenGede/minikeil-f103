import { useEffect, useRef, useState } from 'react';
import type { AppInfo, DownloadMode, ProjectFile, ProjectState, ProjectTemplate, ToolchainInfo } from '../../../shared/types';
import type { DeviceInfo, ToastMsg } from '../types';
import { api, baseName, errText } from '../types';
import {
  defaultMemoryLayout,
  formatHex32,
  inputsToLayout,
  isDefaultMemoryLayout,
  layoutToInputs,
  memoryLayoutFromLd,
  validateMemoryLayout,
  vtorWarning,
  type MemoryLayoutInputs
} from '../../../shared/memoryLayout';

// ------------------------------------------------------------------ Welcome --
export interface WelcomeProps {
  info: AppInfo | null;
  onNew: () => void;
  onOpen: () => void;
  onImport: () => void;
  onDemo: () => void;
  onOpenRecent: (path: string) => void;
  onRefreshToolchain: () => void;
  onChooseGcc: () => void;
  onChooseOcd: () => void;
  onAbout: () => void;
}

export function Welcome(props: WelcomeProps): React.JSX.Element {
  const { info, onNew, onOpen, onImport, onDemo, onOpenRecent, onRefreshToolchain, onChooseGcc, onChooseOcd, onAbout } = props;
  const tc = info?.toolchain;
  const recent = info?.settings.recentProjects ?? [];
  return (
    <div className="welcome">
      <div className="welcome-hero">
        <div className="hero-logo">MK</div>
        <div>
          <h1>MiniKeil-F103</h1>
          <p className="hero-sub">面向 STM32F103 的嵌入式开发环境：编辑 · 编译 · 链接 · Flash / SRAM 双模式下载</p>
        </div>
      </div>

      <div className="welcome-grid">
        <div className="welcome-card">
          <h2>开始</h2>
          <div className="welcome-actions">
            <button type="button" className="big-btn primary" onClick={onNew}>
              <span className="big-btn-title">新建工程</span>
              <span className="big-btn-desc">从 STM32F103 模板创建（PC13 LED + USART1 示例固件）</span>
            </button>
            <button type="button" className="big-btn" onClick={onOpen}>
              <span className="big-btn-title">打开工程</span>
              <span className="big-btn-desc">打开 .mkproj，或直接打开 Keil 的 .uvprojx / .uvproj 工程文件</span>
            </button>
            <button type="button" className="big-btn" onClick={onImport}>
              <span className="big-btn-title">导入 Cube 工程目录</span>
              <span className="big-btn-desc">识别 Core/Src、Core/Startup、*.ld 并生成 .mkproj</span>
            </button>
            <button type="button" className="big-btn" onClick={onDemo}>
              <span className="big-btn-title">打开示例工程</span>
              <span className="big-btn-desc">STM32F103C8T6：PC13 点亮 + USART1 每秒输出 nihao</span>
            </button>
          </div>
          {recent.length > 0 && (
            <div className="recent-block">
              <div className="recent-title">最近打开</div>
              {recent.slice(0, 6).map((p) => (
                <button key={p} type="button" className="recent-item" title={p} onClick={() => onOpenRecent(p)}>
                  {baseName(p.replace(/\.mkproj$/, ''))}
                  <span className="recent-path">{p}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="welcome-card">
          <h2>工具链状态</h2>
          {!tc && <div className="muted">正在检测工具链…</div>}
          {tc && (
            <div className="toolchain-box">
              <div className="tc-row">
                <span className={`dot ${tc.gccBinDir && tc.gccVersion ? 'ok' : 'bad'}`} />
                <div className="tc-info">
                  <div className="tc-name">GNU Arm Embedded GCC</div>
                  <div className="tc-detail">{tc.gccVersion ?? '未找到'}</div>
                  <div className="tc-path" title={tc.gccBinDir}>
                    {tc.gccBinDir ?? '未设置'}
                  </div>
                </div>
                <button type="button" className="small-btn" onClick={onChooseGcc}>
                  选择…
                </button>
              </div>
              <div className="tc-row">
                <span className={`dot ${tc.openocdExe ? 'ok' : 'bad'}`} />
                <div className="tc-info">
                  <div className="tc-name">OpenOCD（ST-Link / J-Link 探针）</div>
                  <div className="tc-detail">{tc.openocdVersion ?? '未找到'}</div>
                  <div className="tc-path" title={tc.openocdExe}>
                    {tc.openocdExe ?? '未设置'}
                  </div>
                </div>
                <button type="button" className="small-btn" onClick={onChooseOcd}>
                  选择…
                </button>
              </div>
              <div className="tc-row">
                <span className={`dot ${tc.openocdScriptsDir ? 'ok' : 'bad'}`} />
                <div className="tc-info">
                  <div className="tc-name">OpenOCD 脚本目录</div>
                  <div className="tc-detail">需要包含 target/stm32f1x.cfg 与 interface/stlink.cfg</div>
                  <div className="tc-path" title={tc.openocdScriptsDir}>
                    {tc.openocdScriptsDir ?? '未找到'}
                  </div>
                </div>
              </div>
              {tc.problems.length > 0 && (
                <ul className="tc-problems">
                  {tc.problems.map((p, i) => (
                    <li key={i}>{p}</li>
                  ))}
                </ul>
              )}
              <div className="tc-actions">
                <button type="button" className="small-btn" onClick={onRefreshToolchain}>
                  重新检测
                </button>
                <span className="muted">默认自动搜索工作区 .tools 目录；也可用环境变量 STM32_GCC_BIN / OPENOCD_BIN。</span>
              </div>
            </div>
          )}

          <h2 style={{ marginTop: 18 }}>两种下载模式</h2>
          <div className="mode-legend">
            <div className="legend-row">
              <span className="mode-chip flash">Flash 模式</span>
              <span>擦除 → 写入 0x08000000 起内部 Flash → 回读校验 → 复位运行。掉电不丢失。</span>
            </div>
            <div className="legend-row">
              <span className="mode-chip sram">SRAM 模式</span>
              <span>直接载入 0x20000000 起 SRAM → 重映射向量表 → 设置 SP/PC 运行。不写 Flash，受 20 KiB 容量限制。</span>
            </div>
          </div>
          <div className="welcome-foot">
            <button type="button" className="link-btn" onClick={onAbout}>
              关于与快速上手
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

// --------------------------------------------------------- NewProjectDialog --
export interface NewProjectDialogProps {
  devices: DeviceInfo[];
  defaultDir: string;
  onCancel: () => void;
  onCreate: (opts: { name: string; dir: string; device: string; template?: ProjectTemplate }) => Promise<void>;
}

export function NewProjectDialog({ devices, defaultDir, onCancel, onCreate }: NewProjectDialogProps): React.JSX.Element {
  const [name, setName] = useState('stm32f103-app');
  const [dir, setDir] = useState(defaultDir);
  const [device, setDevice] = useState('STM32F103C8');
  const [template, setTemplate] = useState<ProjectTemplate>('stdperiph');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const supported = devices.filter((d) => d.id === 'STM32F103C8' || d.id === 'STM32F103CB');

  const browse = async (): Promise<void> => {
    const picked = await api.app.pickDirectory('选择工程保存位置');
    if (picked) setDir(picked);
  };

  const submit = async (): Promise<void> => {
    if (!name.trim()) return setError('请输入工程名');
    if (!dir.trim()) return setError('请选择保存位置');
    setBusy(true);
    setError('');
    try {
      await onCreate({ name: name.trim(), dir, device, template });
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  };

  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal" role="dialog" aria-label="新建工程">
        <div className="modal-head">
          <h3>新建工程</h3>
          <button type="button" className="modal-x" onClick={onCancel}>
            ×
          </button>
        </div>
        <div className="modal-body">
          <label className="field">
            <span className="field-label">工程名</span>
            <input className="text-input" value={name} autoFocus onChange={(e) => setName(e.target.value)} placeholder="例如 stm32f103-led" />
          </label>
          <label className="field">
            <span className="field-label">保存位置</span>
            <div className="input-row">
              <input className="text-input" value={dir} onChange={(e) => setDir(e.target.value)} placeholder="选择工程父目录" />
              <button type="button" className="small-btn" onClick={() => void browse()}>
                浏览…
              </button>
            </div>
            <span className="field-hint">将创建子目录：{dir ? `${dir}\\${name || '工程名'}` : '…'}</span>
          </label>
          <label className="field">
            <span className="field-label">芯片型号</span>
            <select className="text-input" value={device} onChange={(e) => setDevice(e.target.value)}>
              {supported.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.id}（Flash {d.flashKb} KiB / RAM {d.ramKb} KiB）
                </option>
              ))}
            </select>
            <span className="field-hint">STM32F103C8 / CB 均为中容量（MD）器件，共用同一套寄存器与启动文件。</span>
          </label>
          <label className="field">
            <span className="field-label">工程模板</span>
            <select className="text-input" value={template} onChange={(e) => setTemplate(e.target.value as ProjectTemplate)}>
              <option value="stdperiph">STM32F10x 标准外设库 V3.5.0（StdPeriph）</option>
              <option value="min">最小寄存器模板（CMSIS，无外设库）</option>
            </select>
            <span className="field-hint">
              {template === 'stdperiph'
                ? '包含：Core/Src（main.c、uart.c、stm32f10x_it.c、system_stm32f10x.c）、GCC 启动文件 startup_stm32f10x_md.s、StdPeriph 驱动源码与头文件（GPIO/RCC/USART/misc 已加入工程，其余可按需添加）、CMSIS CM3 核心文件；预定义 USE_STDPERIPH_DRIVER、STM32F10X_MD。'
                : '包含：Core/Src（main.c、uart.c、system_stm32f1xx.c）、startup_stm32f103xb.s、STM32F1xx CMSIS 头文件；预定义 STM32F103xB。'}
            </span>
          </label>
          {error && <div className="form-error">{error}</div>}
        </div>
        <div className="modal-foot">
          <button type="button" className="small-btn" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button type="button" className="small-btn primary" onClick={() => void submit()} disabled={busy}>
            {busy ? '正在创建…' : '创建工程'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------- OptionsDialog --
export interface OptionsDialogProps {
  project: ProjectState;
  devices: DeviceInfo[];
  toolchain: ToolchainInfo;
  onCancel: () => void;
  onSave: (data: ProjectFile) => Promise<void>;
  onChooseGcc: () => void;
  onChooseOcd: () => void;
  onRefreshToolchain: () => void;
}

export function OptionsDialog(props: OptionsDialogProps): React.JSX.Element {
  const { project, devices, toolchain, onCancel, onSave, onChooseGcc, onChooseOcd, onRefreshToolchain } = props;
  const [data, setData] = useState<ProjectFile>(() => JSON.parse(JSON.stringify(project.data)) as ProjectFile);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const fallbackDevice: DeviceInfo = {
    id: project.data.device,
    flashKb: 64,
    ramKb: 20,
    pageKb: 1,
    density: 'medium',
    flashBase: 0x08000000,
    ramBase: 0x20000000
  };
  const initialDevice = devices.find((d) => d.id === project.data.device) ?? fallbackDevice;
  const [memInputs, setMemInputs] = useState<MemoryLayoutInputs>(() =>
    layoutToInputs(project.data.memory ?? defaultMemoryLayout(initialDevice))
  );
  const memTouchedRef = useRef(false);

  // Show the layout actually present in the Flash linker script (covers projects
  // created before .mkproj stored `memory`, or a hand-edited .ld).
  useEffect(() => {
    let cancelled = false;
    const rel = project.data.linker.flash;
    if (!rel) return;
    void api.project
      .readFile(rel)
      .then((text) => {
        if (cancelled || memTouchedRef.current) return;
        const parsed = memoryLayoutFromLd(text);
        if (parsed) setMemInputs(layoutToInputs(parsed));
      })
      .catch(() => {
        /* keep .mkproj / device defaults */
      });
    return () => {
      cancelled = true;
    };
  }, [project.filePath, project.data.linker.flash]);

  const curDevice: DeviceInfo = devices.find((d) => d.id === data.device) ?? { ...initialDevice, id: data.device };
  const parsedMem = inputsToLayout(memInputs);
  const memErrors = [
    ...parsedMem.errors,
    ...(parsedMem.layout ? validateMemoryLayout(parsedMem.layout, curDevice) : [])
  ];
  const vtorMsg = parsedMem.layout ? vtorWarning(parsedMem.layout, curDevice) : null;

  const setMemField = (key: keyof MemoryLayoutInputs, value: string): void => {
    memTouchedRef.current = true;
    setMemInputs((prev) => ({ ...prev, [key]: value }));
    setError('');
  };

  const patch = (p: Partial<ProjectFile>): void => setData((d) => ({ ...d, ...p }));
  const patchDl = (p: Partial<ProjectFile['download']>): void =>
    setData((d) => ({ ...d, download: { ...d.download, ...p } }));

  const submit = async (): Promise<void> => {
    if (memErrors.length > 0 || !parsedMem.layout) {
      setError(`内存布局无效：\n${memErrors.join('\n')}`);
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSave({ ...data, memory: parsedMem.layout });
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  };

  const setMode = (mode: DownloadMode): void => patchDl({ mode });

  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="modal modal-wide" role="dialog" aria-label="工程选项">
        <div className="modal-head">
          <h3>工程选项 — {data.name}</h3>
          <button type="button" className="modal-x" onClick={onCancel}>
            ×
          </button>
        </div>
        <div className="modal-body">
          <div className="opt-section">目标设备与下载</div>
          <div className="opt-grid">
            <label className="field">
              <span className="field-label">芯片型号</span>
              <select
                className="text-input"
                value={data.device}
                onChange={(e) => {
                  const nextId = e.target.value;
                  const prevDev = devices.find((d) => d.id === data.device);
                  const nextDev = devices.find((d) => d.id === nextId);
                  setData((d) => ({ ...d, device: nextId }));
                  // Follow the new chip's default layout when the fields still hold the old defaults.
                  const current = inputsToLayout(memInputs);
                  if (prevDev && nextDev && current.layout && isDefaultMemoryLayout(current.layout, prevDev)) {
                    setMemInputs(layoutToInputs(defaultMemoryLayout(nextDev)));
                  }
                }}
              >
                {devices.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.id}（{d.flashKb}K Flash / {d.ramKb}K RAM / 页 {d.pageKb}K）
                  </option>
                ))}
              </select>
            </label>
            <div className="field">
              <span className="field-label">当前下载模式</span>
              <div className="radio-row">
                <label className="radio">
                  <input type="radio" name="dlmode" checked={data.download.mode === 'flash'} onChange={() => setMode('flash')} />
                  Flash（0x08000000）
                </label>
                <label className="radio">
                  <input type="radio" name="dlmode" checked={data.download.mode === 'sram'} onChange={() => setMode('sram')} />
                  SRAM（0x20000000）
                </label>
              </div>
              <span className="field-hint">与菜单「下载」和工具栏的 Flash/SRAM 切换同步。</span>
            </div>
            <label className="field">
              <span className="field-label">调试探针</span>
              <select className="text-input" value={data.download.probe} onChange={(e) => patchDl({ probe: e.target.value as 'stlink' | 'jlink' })}>
                <option value="stlink">ST-Link（interface/stlink.cfg）</option>
                <option value="jlink">J-Link（interface/jlink.cfg）</option>
              </select>
            </label>
            <label className="field">
              <span className="field-label">SWD 时钟（kHz）</span>
              <input
                className="text-input"
                type="number"
                min={100}
                max={4000}
                step={100}
                value={data.download.adapterSpeedKhz}
                onChange={(e) => patchDl({ adapterSpeedKhz: Math.max(100, Math.min(4000, Number(e.target.value) || 1000)) })}
              />
              <span className="field-hint">信号质量差时可降到 400 或 100 kHz。</span>
            </label>
            <label className="field">
              <span className="field-label">SRAM 启动方式</span>
              <select className="text-input" value={data.download.sramBoot} onChange={(e) => patchDl({ sramBoot: e.target.value as 'debugger' | 'bootpins' })}>
                <option value="debugger">调试器引导（写 VTOR、设置 SP/PC 后运行）</option>
                <option value="bootpins">BOOT 引脚引导（需 BOOT0=1、BOOT1=1 后复位）</option>
              </select>
            </label>
            <div className="field">
              <span className="field-label">下载前行为</span>
              <label className="check">
                <input type="checkbox" checked={data.download.autoBuild} onChange={(e) => patchDl({ autoBuild: e.target.checked })} />
                映像缺失或过期时自动重新构建
              </label>
            </div>
          </div>

          <div className="opt-section">内存布局（IROM / IRAM，Flash 模式）</div>
          <div className="opt-grid mem-grid">
            <label className="field">
              <span className="field-label">IROM 起始地址（代码）</span>
              <input
                className="text-input mono-input"
                name="mem-flash-origin"
                value={memInputs.flashOrigin}
                placeholder="0x08000000"
                spellCheck={false}
                onChange={(e) => setMemField('flashOrigin', e.target.value)}
              />
            </label>
            <label className="field">
              <span className="field-label">IROM 大小（KB）</span>
              <input
                className="text-input"
                name="mem-flash-size"
                inputMode="decimal"
                value={memInputs.flashSizeKb}
                placeholder="64"
                onChange={(e) => setMemField('flashSizeKb', e.target.value)}
              />
            </label>
            <label className="field">
              <span className="field-label">IRAM 起始地址（变量）</span>
              <input
                className="text-input mono-input"
                name="mem-ram-origin"
                value={memInputs.ramOrigin}
                placeholder="0x20000000"
                spellCheck={false}
                onChange={(e) => setMemField('ramOrigin', e.target.value)}
              />
            </label>
            <label className="field">
              <span className="field-label">IRAM 大小（KB）</span>
              <input
                className="text-input"
                name="mem-ram-size"
                inputMode="decimal"
                value={memInputs.ramSizeKb}
                placeholder="20"
                onChange={(e) => setMemField('ramSizeKb', e.target.value)}
              />
            </label>
          </div>
          <div className="mem-toolbar">
            <span className="field-hint">
              芯片物理范围：Flash {formatHex32(curDevice.flashBase)}–{formatHex32(curDevice.flashBase + curDevice.flashKb * 1024 - 1)}（
              {curDevice.flashKb} KiB）；RAM {formatHex32(curDevice.ramBase)}–{formatHex32(curDevice.ramBase + curDevice.ramKb * 1024 - 1)}（
              {curDevice.ramKb} KiB）。保存时同步改写 Flash 链接脚本的 MEMORY 与 _estack；SRAM 模式仍使用芯片默认 RAM。
            </span>
            <button
              type="button"
              className="small-btn"
              data-action="mem-default"
              onClick={() => {
                memTouchedRef.current = true;
                setMemInputs(layoutToInputs(defaultMemoryLayout(curDevice)));
                setError('');
              }}
            >
              恢复芯片默认
            </button>
          </div>
          {memErrors.length > 0 && (
            <div className="mem-error" role="alert">
              {memErrors.map((p, i) => (
                <div key={i}>• {p}</div>
              ))}
            </div>
          )}
          {vtorMsg && memErrors.length === 0 && <div className="mem-warning">⚠ {vtorMsg}</div>}

          <div className="opt-section">构建配置</div>
          <div className="opt-grid">
            <label className="field">
              <span className="field-label">Flash 链接脚本</span>
              <input className="text-input" value={data.linker.flash} onChange={(e) => patch({ linker: { ...data.linker, flash: e.target.value } })} />
            </label>
            <label className="field">
              <span className="field-label">SRAM 链接脚本</span>
              <input className="text-input" value={data.linker.sram ?? ''} placeholder="未配置" onChange={(e) => patch({ linker: { ...data.linker, sram: e.target.value || undefined } })} />
            </label>
            <label className="field">
              <span className="field-label">输出名称</span>
              <input className="text-input" value={data.output.name} onChange={(e) => patch({ output: { ...data.output, name: e.target.value } })} />
            </label>
            <label className="field">
              <span className="field-label">输出目录</span>
              <input className="text-input" value={data.output.dir} onChange={(e) => patch({ output: { ...data.output, dir: e.target.value } })} />
            </label>
          </div>

          <div className="opt-section">工具链（全局设置）</div>
          <div className="tc-compact">
            <div className="tc-compact-row">
              <span className={`dot ${toolchain.gccVersion ? 'ok' : 'bad'}`} />
              <span className="tc-compact-label">GCC</span>
              <span className="tc-compact-path" title={toolchain.gccBinDir}>
                {toolchain.gccVersion ?? '未找到'} · {toolchain.gccBinDir ?? '—'}
              </span>
              <button type="button" className="small-btn" onClick={onChooseGcc}>
                选择…
              </button>
            </div>
            <div className="tc-compact-row">
              <span className={`dot ${toolchain.openocdExe ? 'ok' : 'bad'}`} />
              <span className="tc-compact-label">OpenOCD</span>
              <span className="tc-compact-path" title={toolchain.openocdExe}>
                {toolchain.openocdVersion ?? '未找到'} · {toolchain.openocdExe ?? '—'}
              </span>
              <button type="button" className="small-btn" onClick={onChooseOcd}>
                选择…
              </button>
            </div>
            <button type="button" className="link-btn" onClick={onRefreshToolchain}>
              重新检测工具链
            </button>
          </div>

          {error && <div className="form-error">{error}</div>}
        </div>
        <div className="modal-foot">
          <button type="button" className="small-btn" onClick={onCancel} disabled={busy}>
            取消
          </button>
          <button type="button" className="small-btn primary" onClick={() => void submit()} disabled={busy}>
            {busy ? '正在保存…' : '保存'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ------------------------------------------------------------- AboutDialog --
export function AboutDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-label="关于">
        <div className="modal-head">
          <h3>关于 MiniKeil-F103</h3>
          <button type="button" className="modal-x" onClick={onClose}>
            ×
          </button>
        </div>
        <div className="modal-body about-body">
          <p>
            <strong>MiniKeil-F103 0.1.0</strong> —— 仿 Keil μVision 的 STM32F103 嵌入式开发环境：工程管理、C/汇编编辑与语法高亮、GCC 独立编译与链接、以及基于 OpenOCD 的 <strong>Flash / SRAM 双模式下载</strong>。
          </p>
          <h4>快速上手</h4>
          <ol>
            <li>在欢迎页确认“工具链状态”全部为绿色（或手动选择 GCC 的 bin 目录与 openocd.exe）。</li>
            <li>“新建工程”或“打开示例工程”，在左侧工程树中点击源文件开始编辑，Ctrl+S 保存。</li>
            <li>
              按 <kbd>F7</kbd> 构建（编译 + 链接，生成 <code>build/&lt;模式&gt;/</code> 下的 elf/hex/bin 与 manifest.json）。
            </li>
            <li>
              用工具栏或菜单「下载」切换 <strong>Flash</strong> / <strong>SRAM</strong> 模式，按 <kbd>F8</kbd> 下载到开发板。
            </li>
            <li>构建错误显示在底部“问题”页，点击即可跳到对应源码行。</li>
          </ol>
          <h4>两种下载模式</h4>
          <p>
            <strong>Flash 模式</strong>：OpenOCD <code>program &lt;elf&gt; verify reset exit</code>，擦除、编程、回读校验后复位运行。
            <br />
            <strong>SRAM 模式</strong>：使用 SRAM 链接脚本构建（所有段位于 0x20000000 起的 20 KiB RAM），下载前检查容量与布局，通过 <code>load_image</code> 写入后重映射向量表（<code>SCB-&gt;VTOR = 0x20000000</code>）、设置 SP/PC 并运行，全程不写 Flash。
          </p>
          <p className="muted">已知限制：新建工程向导目前提供 STM32F103C8 / C8T6 兼容的 C 工程模板；工程导入支持 Core/Src + Core/Startup + *.ld 结构。</p>
        </div>
        <div className="modal-foot">
          <button type="button" className="small-btn primary" onClick={onClose}>
            知道了
          </button>
        </div>
      </div>
    </div>
  );
}

// ----------------------------------------------------------------- Toasts --
export function Toasts({ toasts, onDismiss }: { toasts: ToastMsg[]; onDismiss: (id: number) => void }): React.JSX.Element {
  return (
    <div className="toasts">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} onClick={() => onDismiss(t.id)} title="点击关闭">
          <span className="toast-icon">{t.kind === 'error' ? '✕' : t.kind === 'success' ? '✓' : 'ℹ'}</span>
          <span className="toast-text">{t.text}</span>
        </div>
      ))}
    </div>
  );
}
