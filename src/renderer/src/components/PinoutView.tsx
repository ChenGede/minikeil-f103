import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PinGenFile, PinMode, PinSetting, PinSpeed, ProjectState } from '../../../shared/types';
import {
  AF_OPTIONS,
  PIN_CAUTION_NOTES,
  PIN_MODE_HINTS,
  PIN_MODE_LABELS,
  PIN_SPEED_OPTIONS,
  describeFixedPin,
  packageOfDevice,
  unsupportedPackageText,
  type PackagePin,
  type PinPackage
} from '../../../shared/pinoutData';
import { api, errText } from '../types';

export interface PinoutViewProps {
  project: ProjectState;
  onProjectUpdate: (state: ProjectState) => void;
  onClose: () => void;
  onOpenFile: (rel: string) => void;
  onToast: (kind: 'info' | 'success' | 'error', text: string) => void;
}

type PreviewState = { files: PinGenFile[]; warnings: string[]; dryRun: boolean };

const LABEL_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

function canon(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canon).join(',')}]`;
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    return `{${Object.keys(obj)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canon(obj[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

function cleanLocal(pins: Record<string, PinSetting> | undefined): Record<string, PinSetting> {
  const out: Record<string, PinSetting> = {};
  if (!pins) return out;
  for (const [k, v] of Object.entries(pins)) {
    if (v && v.mode && v.mode !== 'reset') out[k] = { ...v };
  }
  return out;
}

function categoryOf(mode: PinMode | undefined): 'none' | 'out' | 'in' | 'af' | 'analog' {
  if (!mode || mode === 'reset') return 'none';
  if (mode === 'out_pp' || mode === 'out_od') return 'out';
  if (mode === 'in_float' || mode === 'in_pu' || mode === 'in_pd') return 'in';
  if (mode === 'af_pp' || mode === 'af_od') return 'af';
  return 'analog';
}

const MODE_GROUPS: { title: string; modes: PinMode[] }[] = [
  { title: 'GPIO 输出', modes: ['out_pp', 'out_od'] },
  { title: 'GPIO 输入', modes: ['in_float', 'in_pu', 'in_pd'] },
  { title: '模拟', modes: ['analog'] },
  { title: '复用功能（外设）', modes: ['af_pp', 'af_od'] }
];

const LEGEND: { cls: string; label: string }[] = [
  { cls: 'cat-none', label: '未配置' },
  { cls: 'cat-out', label: '输出' },
  { cls: 'cat-in', label: '输入' },
  { cls: 'cat-af', label: '复用' },
  { cls: 'cat-analog', label: '模拟' }
];

// ------------------------------------------------------------ chip drawing --
const SVG_W = 900;
const SVG_H = 760;
const CX = 450;
const CY = 380;
const BODY = 320;
const LEFT = CX - BODY / 2;
const RIGHT = CX + BODY / 2;
const TOP = CY - BODY / 2;
const BOTTOM = CY + BODY / 2;
const SPAN = 280;
const PAD_LEN = 40;
const PAD_W = 14;

function fixedKindClass(kind: PackagePin['kind']): string {
  if (kind === 'gpio') return '';
  return `kind-${kind}`;
}

interface ChipSvgProps {
  pkg: PinPackage;
  pins: Record<string, PinSetting>;
  selected: string | null;
  deviceLabel: string;
  onSelect: (pin: PackagePin) => void;
}

function ChipSvg({ pkg, pins, selected, deviceLabel, onSelect }: ChipSvgProps): React.JSX.Element {
  const n = pkg.perSide;
  const step = n > 1 ? SPAN / (n - 1) : 0;
  return (
    <svg className="pinout-chip" viewBox={`0 0 ${SVG_W} ${SVG_H}`} role="img" aria-label={`${deviceLabel} ${pkg.name} 引脚图`}>
      <rect x={LEFT} y={TOP} width={BODY} height={BODY} rx={14} fill="#f7f9fc" stroke="#9fb0c4" strokeWidth={1.6} />
      <rect x={LEFT + 9} y={TOP + 9} width={BODY - 18} height={BODY - 18} rx={9} fill="none" stroke="#e1e7ef" strokeWidth={1} />
      <circle cx={LEFT + 22} cy={TOP + 22} r={4} fill="#1a5fb4" />
      <text className="chip-title" x={CX} y={CY - 12} textAnchor="middle">
        {deviceLabel}
      </text>
      <text className="chip-sub" x={CX} y={CY + 12} textAnchor="middle">
        {pkg.name} · {pkg.pins.length} 引脚
      </text>
      <text className="chip-sub2" x={CX} y={CY + 36} textAnchor="middle">
        点击引脚设置功能与标签
      </text>
      <line x1={CX - 60} y1={CY + 48} x2={CX + 60} y2={CY + 48} stroke="#d5dee8" strokeWidth={1} />

      {pkg.pins.map((pin, i) => {
        const side = Math.floor(i / n);
        const idx = i % n;
        let padX = 0;
        let padY = 0;
        let padW = PAD_W;
        let padH = PAD_W;
        let numX = 0;
        let numY = 0;
        let name: React.JSX.Element;
        if (side === 0) {
          // Left side: pin 1 at the top, numbering downwards.
          const y = CY - SPAN / 2 + idx * step;
          padX = LEFT - PAD_LEN;
          padY = y - PAD_W / 2;
          padW = PAD_LEN;
          padH = PAD_W;
          numX = LEFT - PAD_LEN / 2;
          numY = y + 3;
          name = (
            <text className="chip-pin-name" x={LEFT - PAD_LEN - 6} y={y + 4} textAnchor="end">
              {pin.name}
            </text>
          );
        } else if (side === 1) {
          // Bottom side: numbering left -> right.
          const x = CX - SPAN / 2 + idx * step;
          padX = x - PAD_W / 2;
          padY = BOTTOM;
          numX = x;
          numY = BOTTOM + PAD_LEN / 2 + 3;
          name = (
            <text className="chip-pin-name" transform={`translate(${x + 4}, ${BOTTOM + PAD_LEN + 6}) rotate(-90)`} textAnchor="end">
              {pin.name}
            </text>
          );
        } else if (side === 2) {
          // Right side: numbering bottom -> top.
          const y = CY + SPAN / 2 - idx * step;
          padX = RIGHT;
          padY = y - PAD_W / 2;
          padW = PAD_LEN;
          padH = PAD_W;
          numX = RIGHT + PAD_LEN / 2;
          numY = y + 3;
          name = (
            <text className="chip-pin-name" x={RIGHT + PAD_LEN + 6} y={y + 4} textAnchor="start">
              {pin.name}
            </text>
          );
        } else {
          // Top side: numbering right -> left.
          const x = CX + SPAN / 2 - idx * step;
          padX = x - PAD_W / 2;
          padY = TOP - PAD_LEN;
          numX = x;
          numY = TOP - PAD_LEN / 2 + 3;
          name = (
            <text className="chip-pin-name" transform={`translate(${x + 4}, ${TOP - PAD_LEN - 6}) rotate(-90)`} textAnchor="start">
              {pin.name}
            </text>
          );
        }
        const setting = pin.kind === 'gpio' ? pins[pin.name] : undefined;
        const padCls =
          pin.kind === 'gpio' ? `pin-pad cat-${categoryOf(setting?.mode)}` : `pin-pad ${fixedKindClass(pin.kind)}`;
        const tip = [
          `${pin.num} 号引脚 · ${pin.name}`,
          pin.alias ? pin.alias : '',
          pin.kind === 'gpio' ? (setting ? PIN_MODE_LABELS[setting.mode] : '未配置') : '固定功能'
        ]
          .filter(Boolean)
          .join(' · ');
        return (
          <g
            key={pin.name}
            className={`pin-node ${selected === pin.name ? 'selected' : ''}`}
            data-pin={pin.name}
            data-kind={pin.kind}
            onClick={() => onSelect(pin)}
          >
            <title>{tip}</title>
            <rect className={padCls} x={padX} y={padY} width={padW} height={padH} rx={2} />
            <text className="chip-pin-num" x={numX} y={numY} textAnchor="middle">
              {pin.num}
            </text>
            {name}
            {setting?.label && (
              <circle
                className="pin-label-dot"
                cx={side === 0 ? LEFT - 6 : side === 2 ? RIGHT + 6 : side === 1 ? numX : numX}
                cy={side === 0 || side === 2 ? numY - 3 : side === 1 ? BOTTOM + 5 : TOP - 5}
                r={2.6}
              >
                <title>{`标签：${setting.label}`}</title>
              </circle>
            )}
          </g>
        );
      })}
    </svg>
  );
}

// --------------------------------------------------------------- main view --
export function PinoutView(props: PinoutViewProps): React.JSX.Element {
  const { project, onProjectUpdate, onClose, onOpenFile, onToast } = props;
  const pkg = useMemo(() => packageOfDevice(project.data.device), [project.data.device]);
  const initialPins = useMemo(() => cleanLocal(project.data.pinout?.pins), []);
  const [pins, setPins] = useState<Record<string, PinSetting>>(initialPins);
  const [selected, setSelected] = useState<string | null>(null);
  const [labelDraft, setLabelDraft] = useState('');
  const [labelError, setLabelError] = useState<string | null>(null);
  const [preview, setPreview] = useState<PreviewState | null>(null);
  const [previewRel, setPreviewRel] = useState('');
  const [busyGen, setBusyGen] = useState(false);
  const [saveNote, setSaveNote] = useState('已保存');

  const lastSavedRef = useRef(canon(initialPins));
  const saveSeqRef = useRef(0);

  // Adopt external changes (options dialog / regeneration) without fighting autosave.
  const remoteCanon = canon(project.data.pinout?.pins ?? {});
  useEffect(() => {
    if (remoteCanon === lastSavedRef.current) return;
    lastSavedRef.current = remoteCanon;
    setPins(cleanLocal(project.data.pinout?.pins));
    setPreview(null);
  }, [remoteCanon, project.data.pinout]);

  // Debounced autosave into the .mkproj.
  const pinsCanon = canon(pins);
  useEffect(() => {
    if (pinsCanon === lastSavedRef.current) return;
    setSaveNote('正在保存…');
    const timer = window.setTimeout(() => {
      const seq = ++saveSeqRef.current;
      void api.pinout
        .update(pins)
        .then((state) => {
          if (seq !== saveSeqRef.current) return;
          lastSavedRef.current = canon(state.data.pinout?.pins ?? {});
          onProjectUpdate(state);
          setSaveNote('已保存');
        })
        .catch((err) => {
          if (seq !== saveSeqRef.current) return;
          setSaveNote('保存失败');
          onToast('error', `保存引脚配置失败：${errText(err)}`);
        });
    }, 420);
    return () => window.clearTimeout(timer);
  }, [pinsCanon, onProjectUpdate, onToast]);

  const selectedPin = useMemo(() => pkg?.pins.find((p) => p.name === selected) ?? null, [pkg, selected]);
  const selectedSetting = selected ? pins[selected] : undefined;
  const configured = useMemo(
    () =>
      Object.entries(pins).sort(([a], [b]) => {
        const pa = /^P([A-G])(\d+)$/.exec(a);
        const pb = /^P([A-G])(\d+)$/.exec(b);
        if (!pa || !pb) return a.localeCompare(b);
        return pa[1] === pb[1] ? Number(pa[2]) - Number(pb[2]) : pa[1].localeCompare(pb[1]);
      }),
    [pins]
  );
  const pinCount = configured.length;
  const gpioTotal = pkg ? pkg.pins.filter((p) => p.kind === 'gpio').length : 0;

  const selectPin = (key: string | null): void => {
    setSelected(key);
    setLabelDraft(key ? (pins[key]?.label ?? '') : '');
    setLabelError(null);
  };

  const clearPreview = (): void => setPreview(null);

  const pickMode = (mode: PinMode): void => {
    if (!selected) return;
    if (mode === 'reset') {
      setPins((prev) => {
        if (!prev[selected]) return prev;
        const copy = { ...prev };
        delete copy[selected];
        return copy;
      });
      setLabelDraft('');
      setLabelError(null);
      clearPreview();
      return;
    }
    setPins((prev) => {
      const old = prev[selected];
      const next: PinSetting = { mode };
      if (old?.label) next.label = old.label;
      const isOut = mode === 'out_pp' || mode === 'out_od';
      const isAf = mode === 'af_pp' || mode === 'af_od';
      if (isOut || isAf) next.speed = old?.speed ?? '2MHz';
      if (isOut) next.initial = old?.initial ?? 'low';
      if (isAf && old?.signal) next.signal = old.signal;
      return { ...prev, [selected]: next };
    });
    clearPreview();
  };

  const patchSelected = (patch: Partial<PinSetting>): void => {
    if (!selected) return;
    setPins((prev) => {
      const cur = prev[selected];
      if (!cur) return prev;
      return { ...prev, [selected]: { ...cur, ...patch } };
    });
    clearPreview();
  };

  const chooseSignal = (name: string): void => {
    if (!selected) return;
    setPins((prev) => {
      const cur = prev[selected];
      if (!name) {
        if (!cur) return prev;
        const next = { ...cur };
        delete next.signal;
        return { ...prev, [selected]: next };
      }
      const opt = (AF_OPTIONS[selected] ?? []).find((o) => o.name === name);
      const base: PinSetting = cur ? { ...cur } : { mode: 'af_pp', speed: '2MHz' };
      if (opt) base.mode = opt.mode;
      base.speed = base.speed ?? '2MHz';
      base.signal = name;
      delete base.initial;
      return { ...prev, [selected]: base };
    });
    clearPreview();
  };

  const onLabelChange = (raw: string): void => {
    setLabelDraft(raw);
    if (!selected) return;
    const label = raw.trim();
    const cur = pins[selected];
    if (!label) {
      setLabelError(null);
      if (cur?.label) {
        setPins((prev) => {
          const c = prev[selected];
          if (!c) return prev;
          const next = { ...c };
          delete next.label;
          return { ...prev, [selected]: next };
        });
        clearPreview();
      }
      return;
    }
    if (!LABEL_RE.test(label)) {
      setLabelError('需以字母或下划线开头，只能包含字母、数字、下划线');
      return;
    }
    const dup = Object.entries(pins).find(([k, v]) => k !== selected && v.label === label);
    if (dup) {
      setLabelError(`标签 ${label} 已被 ${dup[0]} 使用`);
      return;
    }
    setLabelError(null);
    if (!cur) {
      setLabelError('请先为该引脚选择功能，再设置标签');
      return;
    }
    if (cur.label === label) return;
    setPins((prev) => {
      const c = prev[selected];
      if (!c) return prev;
      return { ...prev, [selected]: { ...c, label } };
    });
    clearPreview();
  };

  const clearAll = (): void => {
    if (pinCount === 0) return;
    if (!window.confirm('确定清空全部引脚配置吗？（已生成的 pin_config.c / pin_config.h 文件不会被删除）')) return;
    setPins({});
    setLabelDraft('');
    setLabelError(null);
    clearPreview();
  };

  const runGenerate = useCallback(
    async (dryRun: boolean): Promise<void> => {
      if (!pkg) return;
      setBusyGen(true);
      try {
        const res = await api.pinout.generate(pins, dryRun);
        if (!res.ok) {
          onToast('error', res.error ?? '生成引脚代码失败');
          return;
        }
        setPreview({ files: res.files, warnings: res.warnings, dryRun });
        setPreviewRel((prev) => {
          if (res.files.some((f) => f.rel === prev)) return prev;
          return res.files.find((f) => f.rel.endsWith('.c'))?.rel ?? res.files[0]?.rel ?? '';
        });
        if (!dryRun && res.state) {
          lastSavedRef.current = canon(res.state.data.pinout?.pins ?? {});
          onProjectUpdate(res.state);
          setSaveNote('已保存并生成');
          onToast('success', `已生成 ${res.files.map((f) => f.rel).join('、')} 并加入工程；在 main() 中调用 pin_config_init()`);
          if (res.warnings.length > 0) onToast('info', `生成提示：${res.warnings[0]}`);
        }
      } catch (err) {
        onToast('error', `生成引脚代码失败：${errText(err)}`);
      } finally {
        setBusyGen(false);
      }
    },
    [pkg, pins, onProjectUpdate, onToast]
  );

  const previewFile = preview ? preview.files.find((f) => f.rel === previewRel) ?? preview.files[0] : null;

  const copyPreview = (): void => {
    if (!previewFile) return;
    void navigator.clipboard
      .writeText(previewFile.content)
      .then(() => onToast('info', `已复制 ${previewFile.rel}`))
      .catch(() => onToast('error', '复制到剪贴板失败'));
  };

  // ---------------------------------------------------------- detail fields --
  const needsSpeed =
    !!selectedSetting && (selectedSetting.mode === 'out_pp' || selectedSetting.mode === 'out_od' || selectedSetting.mode === 'af_pp' || selectedSetting.mode === 'af_od');
  const isOut = !!selectedSetting && (selectedSetting.mode === 'out_pp' || selectedSetting.mode === 'out_od');
  const afList = selected ? AF_OPTIONS[selected] ?? [] : [];
  const signalValue = selectedSetting?.signal ?? '';
  const signalKnown = !signalValue || afList.some((o) => o.name === signalValue);

  return (
    <div className="pinout-view">
      <div className="pinout-head">
        <div className="pinout-title">
          <span className="pinout-title-main">图形化引脚配置</span>
          <span className="pinout-badge">{project.data.device}</span>
          <span className="pinout-badge pkg">{pkg ? `${pkg.name} · ${pkg.pins.length} 脚` : '封装未支持'}</span>
        </div>
        <div className="pinout-head-actions">
          <span className="pinout-save-note" title="引脚配置自动保存到 .mkproj 工程文件">
            {saveNote}
          </span>
          <button
            type="button"
            className="small-btn"
            disabled={!pkg || pinCount === 0 || busyGen}
            title="只在下方预览将要生成的 pin_config.h / pin_config.c，不写入工程"
            onClick={() => void runGenerate(true)}
          >
            预览代码
          </button>
          <button
            type="button"
            className="small-btn primary"
            disabled={!pkg || pinCount === 0 || busyGen}
            title="写入 Core/Inc/pin_config.h 与 Core/Src/pin_config.c，并把源文件加入工程"
            onClick={() => void runGenerate(false)}
          >
            {busyGen ? '正在生成…' : '生成代码并加入工程'}
          </button>
          <button type="button" className="small-btn" onClick={onClose}>
            返回代码编辑
          </button>
        </div>
      </div>

      {!pkg ? (
        <div className="pinout-canvas">
          <div className="pinout-unsupported">
            <div className="pinout-unsupported-title">该芯片封装暂不支持图形化引脚配置</div>
            <p>{unsupportedPackageText(project.data.device)}</p>
          </div>
        </div>
      ) : (
        <div className="pinout-body">
          <div className="pinout-canvas">
            <ChipSvg
              pkg={pkg}
              pins={pins}
              selected={selected}
              deviceLabel={project.data.device}
              onSelect={(pin) => selectPin(pin.name)}
            />
          </div>

          <aside className="pinout-side">
            {!selectedPin ? (
              <div className="pinout-overview">
                <div className="pinout-section-title">使用说明</div>
                <p className="pinout-help">
                  点击芯片图上的引脚，为它选择 <b>GPIO 输出/输入、模拟或复用功能</b>，可设置速度、初始电平和 C 宏标签。配置会自动保存到工程文件；点右上角
                  <b>“生成代码并加入工程”</b> 输出 <code>pin_config_init()</code>，在 <code>main()</code> 里调用一次即可。
                </p>
                <div className="pinout-stats">
                  <span>封装：{pkg.name}</span>
                  <span>
                    已配置：{pinCount} / {gpioTotal} 个 GPIO
                  </span>
                </div>
                <div className="pinout-legend">
                  {LEGEND.map((l) => (
                    <span key={l.cls} className="legend-item">
                      <span className={`legend-dot ${l.cls}`} />
                      {l.label}
                    </span>
                  ))}
                </div>
                <div className="pinout-section-title">已配置引脚</div>
                {configured.length === 0 ? (
                  <div className="pinout-empty">还没有配置任何引脚。点击左侧芯片图上的 PA0、PB12 等引脚开始。</div>
                ) : (
                  <div className="pinout-config-list">
                    {configured.map(([key, setting]) => (
                      <button key={key} type="button" className="pinout-config-row" onClick={() => selectPin(key)}>
                        <span className={`pinout-config-chip cat-${categoryOf(setting.mode)}`}>{key}</span>
                        <span className="pinout-config-main">
                          <span className="pinout-config-mode">{PIN_MODE_LABELS[setting.mode]}</span>
                          {setting.label && <span className="pinout-config-label">{setting.label}</span>}
                        </span>
                        <span className="pinout-config-sig">{setting.signal ?? ''}</span>
                      </button>
                    ))}
                  </div>
                )}
                {pinCount > 0 && (
                  <button type="button" className="link-btn pinout-clear" onClick={clearAll}>
                    清空全部引脚配置
                  </button>
                )}
              </div>
            ) : (
              <div className="pinout-detail">
                <div className="pinout-detail-head">
                  <div>
                    <span className="pinout-pin-name">{selectedPin.name}</span>
                    {selectedPin.alias && <span className="pinout-pin-alias">{selectedPin.alias}</span>}
                    <div className="pinout-pin-sub">
                      第 {selectedPin.num} 号引脚 · {pkg.name}
                      {selectedPin.kind === 'gpio'
                        ? ` · ${selectedSetting ? PIN_MODE_LABELS[selectedSetting.mode] : '未配置'}`
                        : selectedPin.kind === 'power'
                          ? ' · 电源/地'
                          : selectedPin.kind === 'reset'
                            ? ' · 复位'
                            : ' · 启动选择'}
                    </div>
                  </div>
                  {selectedPin.kind === 'gpio' && selectedSetting && (
                    <button type="button" className="small-btn" onClick={() => pickMode('reset')}>
                      恢复复位
                    </button>
                  )}
                </div>

                {selectedPin.kind !== 'gpio' ? (
                  <div className="pinout-fixed-note">
                    <div className="pinout-fixed-title">固定功能引脚，不可配置</div>
                    <p>{describeFixedPin(selectedPin.name)}</p>
                    {selectedPin.alias && <p className="pinout-fixed-alias">数据手册名称：{selectedPin.alias}</p>}
                  </div>
                ) : (
                  <>
                    <div className="pinout-section-title">引脚功能</div>
                    <button
                      type="button"
                      className={`mode-btn reset-btn ${!selectedSetting ? 'active' : ''}`}
                      title={PIN_MODE_HINTS.reset}
                      onClick={() => pickMode('reset')}
                    >
                      未配置（复位）
                    </button>
                    {MODE_GROUPS.map((group) => (
                      <div key={group.title} className="mode-group">
                        <div className="mode-group-label">{group.title}</div>
                        <div className="mode-grid">
                          {group.modes.map((mode) => (
                            <button
                              key={mode}
                              type="button"
                              className={`mode-btn ${selectedSetting?.mode === mode ? 'active' : ''}`}
                              title={PIN_MODE_HINTS[mode]}
                              onClick={() => pickMode(mode)}
                            >
                              {PIN_MODE_LABELS[mode]}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}

                    {selectedSetting && (
                      <div className="pinout-options">
                        {needsSpeed && (
                          <label className="field">
                            <span className="field-label">输出速度</span>
                            <select
                              className="text-input"
                              value={selectedSetting.speed ?? '2MHz'}
                              onChange={(e) => patchSelected({ speed: e.target.value as PinSpeed })}
                            >
                              {PIN_SPEED_OPTIONS.map((s) => (
                                <option key={s.value} value={s.value}>
                                  {s.label}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                        {isOut && (
                          <label className="field">
                            <span className="field-label">初始电平</span>
                            <select
                              className="text-input"
                              value={selectedSetting.initial ?? 'low'}
                              onChange={(e) => patchSelected({ initial: e.target.value === 'high' ? 'high' : 'low' })}
                            >
                              <option value="low">低电平（0 V）</option>
                              <option value="high">高电平（3.3 V）</option>
                            </select>
                            <span className="field-hint">
                              在 GPIO_Init 之前写入输出寄存器，上电/初始化瞬间即为该电平。
                            </span>
                          </label>
                        )}
                        {(afList.length > 0 || signalValue) && (
                          <label className="field">
                            <span className="field-label">复用信号（仅标注，自动选复用模式）</span>
                            <select className="text-input" value={signalValue} onChange={(e) => chooseSignal(e.target.value)}>
                              <option value="">（不指定）</option>
                              {!signalKnown && signalValue && <option value={signalValue}>{signalValue}</option>}
                              {afList.map((o) => (
                                <option key={o.name} value={o.name}>
                                  {o.name}
                                  {o.mode === 'af_od' ? '（开漏）' : ''}
                                  {o.remap ? '（需重映射）' : ''}
                                </option>
                              ))}
                            </select>
                            <span className="field-hint">
                              只配置引脚的复用模式；外设时钟、波特率、AFIO 重映射等仍需在代码里自行初始化。
                            </span>
                          </label>
                        )}
                        <label className="field">
                          <span className="field-label">引脚标签（生成 C 宏）</span>
                          <input
                            className={`text-input ${labelError ? 'invalid' : ''}`}
                            value={labelDraft}
                            maxLength={48}
                            placeholder="例如 LED / BUZZER（可留空）"
                            onChange={(e) => onLabelChange(e.target.value)}
                          />
                          {labelError ? (
                            <span className="pinout-field-error">{labelError}</span>
                          ) : (
                            <span className="field-hint">
                              生成宏：
                              <code>
                                {labelDraft.trim() ? `${labelDraft.trim()}_PORT / ${labelDraft.trim()}_PIN` : 'LABEL_PORT / LABEL_PIN'}
                              </code>
                            </span>
                          )}
                        </label>
                      </div>
                    )}

                    {PIN_CAUTION_NOTES[selectedPin.name] && (
                      <div className="pinout-caution">⚠ {PIN_CAUTION_NOTES[selectedPin.name]}</div>
                    )}
                  </>
                )}
              </div>
            )}
          </aside>
        </div>
      )}

      {preview && previewFile && (
        <div className="pinout-preview">
          <div className="pinout-preview-head">
            <div className="pinout-preview-tabs">
              {preview.files.map((f) => (
                <button
                  key={f.rel}
                  type="button"
                  className={`pv-tab ${previewFile.rel === f.rel ? 'active' : ''}`}
                  onClick={() => setPreviewRel(f.rel)}
                >
                  {f.rel}
                </button>
              ))}
            </div>
            <div className="pinout-preview-actions">
              <span className="pv-note">{preview.dryRun ? '预览（尚未写入工程）' : '已写入工程'}</span>
              <button type="button" className="small-btn" onClick={copyPreview}>
                复制
              </button>
              <button type="button" className="small-btn" onClick={() => onOpenFile(previewFile.rel)}>
                在编辑器中打开
              </button>
              <button type="button" className="small-btn" onClick={() => setPreview(null)}>
                收起
              </button>
            </div>
          </div>
          {preview.warnings.length > 0 && (
            <div className="pinout-warnings">
              {preview.warnings.map((w, i) => (
                <div key={i}>⚠ {w}</div>
              ))}
            </div>
          )}
          <pre className="pinout-code">{previewFile.content}</pre>
        </div>
      )}
    </div>
  );
}
