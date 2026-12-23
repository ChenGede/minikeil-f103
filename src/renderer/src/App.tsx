import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AppInfo, Diagnostic, DownloadMode, ProbeInfo, ProjectFile, ProjectState } from '../../shared/types';
import { MenuBar } from './components/MenuBar';
import { Toolbar } from './components/Toolbar';
import { ProjectTree } from './components/ProjectTree';
import { EditorTabs } from './components/EditorTabs';
import { MonacoEditor } from './components/MonacoEditor';
import { OutputPanel } from './components/OutputPanel';
import { StatusBar } from './components/StatusBar';
import { PinoutView } from './components/PinoutView';
import { AssistantPanel } from './components/AssistantPanel';
import { AboutDialog, NewProjectDialog, OptionsDialog, Toasts, Welcome } from './components/Dialogs';
import { api, countDiagnostics, errText, type BottomTab, type DeviceInfo, type JumpTarget, type OpenFile, type ProgressState, type ToastMsg } from './types';
import { languageOf } from './monaco/setup';
import { setCompletionSymbols } from './monaco/cCompletion';

export default function App(): React.JSX.Element {
  const [info, setInfo] = useState<AppInfo | null>(null);
  const [project, setProject] = useState<ProjectState | null>(null);
  const [files, setFiles] = useState<OpenFile[]>([]);
  const [activeRel, setActiveRel] = useState<string | null>(null);
  const [mode, setMode] = useState<DownloadMode>('flash');
  const [buildLines, setBuildLines] = useState<string[]>([]);
  const [downloadLines, setDownloadLines] = useState<string[]>([]);
  const [diagnostics, setDiagnostics] = useState<Diagnostic[]>([]);
  const [liveDiagnostics, setLiveDiagnostics] = useState<Diagnostic[]>([]);
  const [liveCheck, setLiveCheck] = useState<boolean>(() => localStorage.getItem('mk:liveCheck') !== '0');
  const [bottomTab, setBottomTab] = useState<BottomTab>('build');
  const [centerView, setCenterView] = useState<'code' | 'pinout'>('code');
  const [assistantOpen, setAssistantOpen] = useState<boolean>(() => localStorage.getItem('mk:aiOpen') === '1');
  const [aiSettingsNonce, setAiSettingsNonce] = useState(0);
  const [insertReq, setInsertReq] = useState<{ text: string; nonce: number } | null>(null);
  const [progress, setProgress] = useState<ProgressState | null>(null);
  const [busyBuild, setBusyBuild] = useState(false);
  const [busyDownload, setBusyDownload] = useState(false);
  const [status, setStatus] = useState('就绪');
  const [toasts, setToasts] = useState<ToastMsg[]>([]);
  const [dialog, setDialog] = useState<null | 'new' | 'options' | 'about'>(null);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [probe, setProbe] = useState<(ProbeInfo & { ok: boolean; errorCode?: string }) | null>(null);
  const [jump, setJump] = useState<JumpTarget | null>(null);
  const [newProjectDir, setNewProjectDir] = useState<string>(() => localStorage.getItem('mk:lastNewDir') ?? '');

  const toastIdRef = useRef(1);
  const projectRef = useRef<ProjectState | null>(null);
  const filesRef = useRef<OpenFile[]>([]);
  const activeRef = useRef<string | null>(null);
  const modeRef = useRef<DownloadMode>('flash');
  const busyBuildRef = useRef(false);
  const busyDownloadRef = useRef(false);
  const bottomTabRef = useRef<BottomTab>('build');
  const prevProjectPath = useRef<string | null>(null);
  const dialogRef = useRef<typeof dialog>(null);
  const infoRef = useRef<AppInfo | null>(null);
  const lintSeqRef = useRef(0);
  projectRef.current = project;
  filesRef.current = files;
  activeRef.current = activeRel;
  modeRef.current = mode;
  busyBuildRef.current = busyBuild;
  busyDownloadRef.current = busyDownload;
  bottomTabRef.current = bottomTab;
  dialogRef.current = dialog;
  infoRef.current = info;

  const pushToast = useCallback((kind: ToastMsg['kind'], text: string): void => {
    const id = toastIdRef.current++;
    setToasts((prev) => [...prev.slice(-3), { id, kind, text }]);
    window.setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), kind === 'error' ? 9000 : 5000);
  }, []);

  const refreshInfo = useCallback(async (): Promise<void> => {
    try {
      const next = await api.app.info();
      setInfo(next);
    } catch {
      /* ignore */
    }
  }, []);

  const pushLine = (channel: 'build' | 'download', line: string): void => {
    if (channel === 'build') setBuildLines((prev) => [...prev.slice(-1999), line]);
    else setDownloadLines((prev) => [...prev.slice(-1999), line]);
  };

  // ------------------------------------------------------------ main events --
  useEffect(() => {
    const off = api.onEvent((evt) => {
      switch (evt.type) {
        case 'output':
          pushLine(evt.channel, evt.line);
          break;
        case 'build-done': {
          setBusyBuild(false);
          setDiagnostics(evt.result.diagnostics ?? []);
          setLiveDiagnostics([]);
          setStatus(evt.result.ok ? '构建成功' : '构建失败');
          if (!evt.result.ok) {
            if (evt.result.diagnostics?.length) setBottomTab('problems');
          }
          break;
        }
        case 'progress':
          setProgress({ mode: evt.mode, stage: evt.stage, percent: evt.percent, message: evt.message });
          break;
        case 'download-done': {
          setBusyDownload(false);
          const r = evt.result;
          if (r.ok) {
            setStatus(r.message ?? '下载完成');
            pushToast('success', `${r.mode === 'sram' ? 'SRAM' : 'Flash'} 下载成功：${r.message ?? ''}`);
          } else {
            setStatus('下载失败');
            pushToast('error', `${r.errorCode ?? '下载失败'}：${r.message ?? ''}`);
            setBottomTab('download');
          }
          break;
        }
        case 'probe': {
          setProbe(evt.info);
          if (evt.info.ok) {
            pushToast('success', `识别到目标 ${evt.info.matchedDevice ?? '未知型号'}（${evt.info.deviceId ?? '?'}）`);
          } else {
            const last = evt.info.warnings[evt.info.warnings.length - 1] ?? '探测失败';
            pushToast('error', last);
          }
          break;
        }
        case 'project-changed': {
          const incoming = evt.state as ProjectState | null;
          setProject(incoming);
          if (!incoming) {
            prevProjectPath.current = null;
            setFiles([]);
            setActiveRel(null);
            setDiagnostics([]);
            setLiveDiagnostics([]);
            setProbe(null);
            setProgress(null);
            setDownloadLines([]);
            setCenterView('code');
            setStatus('就绪');
            if (infoRef.current) setMode(infoRef.current.settings.defaultMode);
            break;
          }
          if (prevProjectPath.current !== incoming.filePath) {
            prevProjectPath.current = incoming.filePath;
            setFiles([]);
            setActiveRel(null);
            setDiagnostics([]);
            setLiveDiagnostics([]);
            setProbe(null);
            setProgress(null);
            setBuildLines([]);
            setDownloadLines([]);
            setBottomTab('build');
            setCenterView('code');
            setMode(incoming.data.download.mode);
            setStatus(`已打开工程：${incoming.data.name}`);
            void refreshInfo();
          } else {
            setMode(incoming.data.download.mode);
          }
          break;
        }
        case 'mode-changed':
          setMode(evt.mode);
          setStatus(`下载模式已切换为 ${evt.mode === 'sram' ? 'SRAM' : 'Flash'}`);
          break;
      }
    });
    return () => off();
  }, [pushToast, refreshInfo]);

  // --------------------------------------------------------------- startup --
  useEffect(() => {
    void (async () => {
      try {
        const [appInfo, devs, state] = await Promise.all([api.app.info(), api.devices.list(), api.project.state()]);
        setInfo(appInfo);
        setDevices(devs);
        setMode(state ? state.data.download.mode : appInfo.settings.defaultMode);
        if (state) {
          prevProjectPath.current = state.filePath;
          setProject(state);
        }
      } catch (err) {
        pushToast('error', `初始化失败：${errText(err)}`);
      }
    })();
  }, [pushToast]);

  // ------------------------------------------------------- editor intellisense --
  // Completion symbols come from the project headers (refreshed per project/options).
  const projectPath = project?.filePath ?? null;
  const includesKey = project?.data.includes.join(';') ?? '';
  useEffect(() => {
    if (!projectPath) {
      setCompletionSymbols([]);
      return;
    }
    let cancelled = false;
    void api.symbols
      .list()
      .then((list) => {
        if (!cancelled) setCompletionSymbols(list);
      })
      .catch(() => {
        /* completion falls back to keywords/snippets */
      });
    return () => {
      cancelled = true;
    };
  }, [projectPath, includesKey]);

  // Live GCC syntax check of the active unsaved buffer (debounced; stale results ignored).
  const activeFile = files.find((f) => f.rel === activeRel) ?? null;
  const activeContent = activeFile?.content;

  useEffect(() => {
    lintSeqRef.current++;
    setLiveDiagnostics([]);
  }, [activeRel, liveCheck, projectPath]);

  useEffect(() => {
    if (!liveCheck || !projectPath || !activeRel || activeContent === undefined) return;
    if (!/\.(c|cc|cpp|cxx)$/i.test(activeRel)) return;
    const rel = activeRel;
    const content = activeContent;
    const seq = ++lintSeqRef.current;
    const timer = window.setTimeout(() => {
      void api.lint
        .check(rel, content)
        .then((res) => {
          if (lintSeqRef.current !== seq) return;
          if (activeRef.current !== rel) return;
          if (res.cancelled) return;
          setLiveDiagnostics(res.diagnostics.filter((d) => d.severity === 'error' || d.severity === 'warning'));
        })
        .catch(() => {
          /* transient lint failures are silent; build still reports errors */
        });
    }, 550);
    return () => window.clearTimeout(timer);
  }, [liveCheck, projectPath, activeRel, activeContent]);

  const toggleLiveCheck = useCallback((): void => {
    setLiveCheck((prev) => {
      const next = !prev;
      localStorage.setItem('mk:liveCheck', next ? '1' : '0');
      return next;
    });
  }, []);

  // ----------------------------------------------------------- file helpers --
  const openFile = useCallback(async (rel: string): Promise<void> => {
    if (filesRef.current.some((f) => f.rel === rel)) {
      setActiveRel(rel);
      return;
    }
    try {
      const content = await api.project.readFile(rel);
      setFiles((prev) => (prev.some((f) => f.rel === rel) ? prev : [...prev, { rel, content, saved: content, language: languageOf(rel) }]));
      setActiveRel(rel);
    } catch (err) {
      pushToast('error', `无法打开 ${rel}：${errText(err)}`);
    }
  }, [pushToast]);

  const closeFile = useCallback((rel: string): void => {
    setFiles((prev) => {
      const idx = prev.findIndex((f) => f.rel === rel);
      const next = prev.filter((f) => f.rel !== rel);
      if (activeRef.current === rel) {
        const fallback = next[Math.min(idx, next.length - 1)];
        setActiveRel(fallback ? fallback.rel : null);
      }
      return next;
    });
  }, []);

  const onEditorChange = useCallback((rel: string, value: string): void => {
    setFiles((prev) => prev.map((f) => (f.rel === rel ? { ...f, content: value } : f)));
  }, []);

  const saveActive = useCallback(async (): Promise<void> => {
    const rel = activeRef.current;
    if (!rel) return;
    const file = filesRef.current.find((f) => f.rel === rel);
    if (!file) return;
    try {
      await api.project.writeFile(rel, file.content);
      setFiles((prev) => prev.map((f) => (f.rel === rel ? { ...f, saved: f.content } : f)));
      setStatus(`已保存 ${rel}`);
    } catch (err) {
      pushToast('error', `保存失败：${errText(err)}`);
    }
  }, [pushToast]);

  const saveAllDirty = useCallback(async (): Promise<void> => {
    const dirty = filesRef.current.filter((f) => f.content !== f.saved);
    for (const f of dirty) {
      await api.project.writeFile(f.rel, f.content);
    }
    if (dirty.length) {
      setFiles((prev) => prev.map((f) => (f.content !== f.saved ? { ...f, saved: f.content } : f)));
      setStatus(`已自动保存 ${dirty.length} 个文件`);
    }
  }, []);

  // ---------------------------------------------------------------- actions --
  const doBuild = useCallback(
    async (clean: boolean): Promise<void> => {
      if (!projectRef.current || busyBuildRef.current) return;
      setBusyBuild(true);
      setBottomTab('build');
      setBuildLines([]);
      setDiagnostics([]);
      setLiveDiagnostics([]);
      lintSeqRef.current++;
      setProgress(null);
      setStatus(clean ? '正在重新构建…' : '正在构建…');
      try {
        await saveAllDirty();
        const res = await api.build.build(modeRef.current, { clean });
        if (!res.ok) {
          if (res.errorCode === 'E_TOOLCHAIN_NOT_FOUND') {
            pushToast('error', res.message ?? '工具链未就绪，请先在欢迎页/工程选项中配置 GCC 与 OpenOCD');
            setDialog('options');
          } else if (!projectRef.current || res.errorCode === 'E_NO_PROJECT') {
            /* handled by error output */
          }
        }
      } catch (err) {
        const msg = errText(err);
        const m = /尚未打开工程/.exec(msg);
        pushToast('error', m ? '请先打开工程' : msg);
      } finally {
        setBusyBuild(false);
      }
    },
    [pushToast, saveAllDirty]
  );

  const doDownload = useCallback(async (): Promise<void> => {
    if (!projectRef.current) return;
    if (busyDownloadRef.current) return;
    setBusyDownload(true);
    setBottomTab('download');
    setDownloadLines([]);
    setProgress({ mode: modeRef.current, stage: 'prepare', percent: 0, message: '准备下载' });
    setStatus('正在下载…');
    try {
      await saveAllDirty();
      const res = await api.download.start(modeRef.current);
      if (!res.ok) {
        if (res.errorCode === 'E_TOOLCHAIN_NOT_FOUND') {
          pushToast('error', res.message ?? '工具链未就绪');
        }
      }
    } catch (err) {
      pushToast('error', errText(err));
      setProgress(null);
    } finally {
      setBusyDownload(false);
    }
  }, [pushToast, saveAllDirty]);

  const doProbe = useCallback(async (): Promise<void> => {
    if (!projectRef.current || busyDownloadRef.current) return;
    setStatus('正在探测目标芯片…');
    try {
      await api.download.probe();
    } catch (err) {
      pushToast('error', errText(err));
    }
  }, [pushToast]);

  const changeMode = useCallback(
    async (next: DownloadMode): Promise<void> => {
      if (busyDownloadRef.current) {
        pushToast('info', '下载进行中，暂时不能切换模式');
        return;
      }
      if (next === modeRef.current) return;
      try {
        if (projectRef.current) await api.download.setMode(next);
        else {
          setMode(next);
          await api.download.setMode(next);
          await refreshInfo();
        }
      } catch (err) {
        pushToast('error', errText(err));
      }
    },
    [pushToast, refreshInfo]
  );

  const openProject = useCallback(async (): Promise<void> => {
    try {
      await api.project.open();
    } catch (err) {
      pushToast('error', errText(err));
    }
  }, [pushToast]);

  const openRecent = useCallback(async (p: string): Promise<void> => {
    try {
      await api.project.open(p);
    } catch (err) {
      pushToast('error', errText(err));
    }
  }, [pushToast]);

  const importCube = useCallback(async (): Promise<void> => {
    try {
      await api.project.importCube();
    } catch (err) {
      pushToast('error', errText(err));
    }
  }, [pushToast]);

  const openDemo = useCallback(async (): Promise<void> => {
    try {
      await api.project.openDemo();
    } catch (err) {
      pushToast('error', errText(err));
    }
  }, [pushToast]);

  const closeProject = useCallback(async (): Promise<void> => {
    if (busyBuildRef.current || busyDownloadRef.current) {
      pushToast('info', '正在构建/下载，请先停止任务');
      return;
    }
    try {
      await api.project.close();
    } catch (err) {
      pushToast('error', errText(err));
    }
  }, [pushToast]);

  const handleAction = useCallback(
    async (action: string): Promise<void> => {
      if (action.startsWith('open-recent:')) {
        void openRecent(action.slice('open-recent:'.length));
        return;
      }
      switch (action) {
        case 'new':
          setDialog('new');
          break;
        case 'open':
          void openProject();
          break;
        case 'import':
          void importCube();
          break;
        case 'demo':
          void openDemo();
          break;
        case 'save':
          void saveActive();
          break;
        case 'close':
          void closeProject();
          break;
        case 'exit':
          window.close();
          break;
        case 'addFiles': {
          try {
            await saveAllDirty();
            await api.project.addFiles();
          } catch (err) {
            pushToast('error', errText(err));
          }
          break;
        }
        case 'removeFile': {
          const rel = activeRef.current;
          if (!rel || !projectRef.current) break;
          try {
            await api.project.removeFile(rel);
            closeFile(rel);
            pushToast('info', `已从工程移除 ${rel}（磁盘文件未删除）`);
          } catch (err) {
            pushToast('error', errText(err));
          }
          break;
        }
        case 'options':
          if (projectRef.current) setDialog('options');
          break;
        case 'pinout':
          if (projectRef.current) setCenterView('pinout');
          break;
        case 'assistant':
          setAssistantOpen((prev) => {
            const next = !prev;
            localStorage.setItem('mk:aiOpen', next ? '1' : '0');
            return next;
          });
          break;
        case 'assistantSettings':
          setAssistantOpen(true);
          localStorage.setItem('mk:aiOpen', '1');
          setAiSettingsNonce((n) => n + 1);
          break;
        case 'code':
          setCenterView('code');
          break;
        case 'build':
          void doBuild(false);
          break;
        case 'rebuild':
          void doBuild(true);
          break;
        case 'clean':
          if (!projectRef.current) break;
          try {
            await api.build.clean(modeRef.current);
            setDiagnostics([]);
            setStatus('已清理构建目录');
          } catch (err) {
            pushToast('error', errText(err));
          }
          break;
        case 'cancelBuild':
          await api.build.cancel();
          break;
        case 'mode-flash':
          void changeMode('flash');
          break;
        case 'mode-sram':
          void changeMode('sram');
          break;
        case 'download':
          void doDownload();
          break;
        case 'cancelDownload':
          await api.download.cancel();
          break;
        case 'probe':
          void doProbe();
          break;
        case 'tab-build':
          setBottomTab('build');
          break;
        case 'tab-problems':
          setBottomTab('problems');
          break;
        case 'tab-download':
          setBottomTab('download');
          break;
        case 'about':
          setDialog('about');
          break;
        case 'openWorkspace':
          pushToast('info', `工作区：${infoRef.current?.workspace ?? '未知'}`);
          break;
        default:
          break;
      }
    },
    [changeMode, closeFile, closeProject, doBuild, doDownload, doProbe, importCube, openDemo, openProject, openRecent, pushToast, saveActive, saveAllDirty]
  );
  const actionRef = useRef(handleAction);
  actionRef.current = handleAction;

  // --------------------------------------------------------------- hotkeys --
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (dialogRef.current) return;
      if (e.key === 'F7') {
        e.preventDefault();
        void actionRef.current(e.shiftKey ? 'rebuild' : 'build');
      } else if (e.key === 'F8') {
        e.preventDefault();
        void actionRef.current('download');
      } else if (e.ctrlKey && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        void actionRef.current('save');
      } else if (e.ctrlKey && (e.key === 'o' || e.key === 'O')) {
        e.preventDefault();
        void actionRef.current('open');
      } else if (e.ctrlKey && (e.key === 'n' || e.key === 'N')) {
        e.preventDefault();
        void actionRef.current('new');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // ---------------------------------------------------------------- derived --
  const deviceInfo = useMemo(() => {
    if (!project) return null;
    const id = project.data.device.toUpperCase();
    const d = devices.find((x) => id === x.id || id.startsWith(x.id));
    return d ? { flashKb: d.flashKb, ramKb: d.ramKb } : null;
  }, [project, devices]);

  const onProblemClick = useCallback(
    (d: Diagnostic): void => {
      if (!d.file) return;
      void openFile(d.file).then(() => {
        setJump({ rel: d.file, line: d.line, column: d.column, nonce: Date.now() });
      });
    },
    [openFile]
  );

  const toolbarInfo = info?.toolchain;
  const liveCounts = countDiagnostics(liveDiagnostics);
  const aiDiagnostics = useMemo(() => [...diagnostics, ...liveDiagnostics], [diagnostics, liveDiagnostics]);

  const setAssistantVisible = useCallback((next: boolean): void => {
    setAssistantOpen(next);
    localStorage.setItem('mk:aiOpen', next ? '1' : '0');
  }, []);

  const insertAiCode = useCallback(
    (code: string): void => {
      if (!projectRef.current) return;
      if (!activeRef.current) {
        pushToast('info', '请先在编辑器中打开一个文件，再插入代码');
        return;
      }
      setCenterView('code');
      setInsertReq({ text: code, nonce: Date.now() });
    },
    [pushToast]
  );

  return (
    <div className="app">
      <MenuBar
        hasProject={!!project}
        mode={mode}
        busyBuild={busyBuild}
        busyDownload={busyDownload}
        recentProjects={info?.settings.recentProjects ?? []}
        pinoutOpen={centerView === 'pinout'}
        assistantOpen={assistantOpen}
        onAction={(a) => void handleAction(a)}
      />
      <Toolbar
        hasProject={!!project}
        mode={mode}
        busyBuild={busyBuild}
        busyDownload={busyDownload}
        pinoutOpen={centerView === 'pinout'}
        assistantOpen={assistantOpen}
        onAction={(a) => void handleAction(a)}
      />

      {!project ? (
        <div className="welcome-scroll">
          <Welcome
            info={info}
            onNew={() => setDialog('new')}
            onOpen={() => void openProject()}
            onImport={() => void importCube()}
            onDemo={() => void openDemo()}
            onOpenRecent={(p) => void openRecent(p)}
            onRefreshToolchain={() => void api.toolchain.detect().then((tc) => setInfo((i) => (i ? { ...i, toolchain: tc } : i)))}
            onChooseGcc={() => void api.toolchain.chooseGccDir().then((tc) => setInfo((i) => (i ? { ...i, toolchain: tc } : i)))}
            onChooseOcd={() => void api.toolchain.chooseOpenOcdExe().then((tc) => setInfo((i) => (i ? { ...i, toolchain: tc } : i)))}
            onAbout={() => setDialog('about')}
          />
        </div>
      ) : (
        <div className="workspace">
          <ProjectTree project={project} activeRel={activeRel} onOpen={(rel) => void openFile(rel)} onAction={(a) => void handleAction(a)} />
          <div className="center">
            {centerView === 'pinout' ? (
              <PinoutView
                key={project.filePath}
                project={project}
                onProjectUpdate={setProject}
                onClose={() => setCenterView('code')}
                onOpenFile={(rel) => {
                  setCenterView('code');
                  void openFile(rel);
                }}
                onToast={pushToast}
              />
            ) : (
              <>
                <div className="editor-area">
                  {files.length > 0 && <EditorTabs files={files} activeRel={activeRel} onSelect={setActiveRel} onClose={closeFile} />}
                  {files.length === 0 ? (
                    <div className="editor-empty">
                      <div className="editor-empty-title">从左侧工程树选择文件开始编辑</div>
                      <div className="editor-empty-sub">
                        工程：
                        {project.data.name} · 目标 {project.data.device} · 双击或单击文件即可打开
                      </div>
                      <div className="empty-actions">
                        <button type="button" className="small-btn" onClick={() => void handleAction('addFiles')}>
                          添加源文件…
                        </button>
                        <button type="button" className="small-btn" onClick={() => setDialog('options')}>
                          工程选项…
                        </button>
                        <button type="button" className="small-btn" onClick={() => setCenterView('pinout')}>
                          图形化引脚配置…
                        </button>
                      </div>
                    </div>
                  ) : (
                    <MonacoEditor
                      files={files}
                      activeRel={activeRel}
                      diagnostics={diagnostics}
                      liveDiagnostics={liveDiagnostics}
                      jump={jump}
                      insert={insertReq}
                      onInsertConsumed={() => setInsertReq(null)}
                      onChange={onEditorChange}
                      onSave={() => void saveActive()}
                    />
                  )}
                </div>
                <OutputPanel
                  tab={bottomTab}
                  onTab={setBottomTab}
                  buildLines={buildLines}
                  downloadLines={downloadLines}
                  diagnostics={diagnostics}
                  progress={progress}
                  busyDownload={busyDownload}
                  onProblemClick={onProblemClick}
                  onClear={(which) => (which === 'build' ? setBuildLines([]) : setDownloadLines([]))}
                  onCancelDownload={() => void api.download.cancel()}
                />
              </>
            )}
          </div>
          <AssistantPanel
            key={project.filePath}
            open={assistantOpen}
            onClose={() => setAssistantVisible(false)}
            project={project}
            activeFile={activeFile}
            diagnostics={aiDiagnostics}
            buildLines={buildLines}
            settingsNonce={aiSettingsNonce}
            onInsertCode={insertAiCode}
            onToast={pushToast}
          />
        </div>
      )}

      <StatusBar
        project={project}
        toolchain={toolbarInfo ?? { ok: false, problems: [] }}
        mode={mode}
        status={status}
        busyBuild={busyBuild}
        busyDownload={busyDownload}
        probe={probe}
        deviceInfo={deviceInfo}
        liveCheck={liveCheck}
        liveErrors={liveCounts.errors}
        liveWarnings={liveCounts.warnings}
        onToggleLiveCheck={toggleLiveCheck}
      />

      {dialog === 'new' && (
        <NewProjectDialog
          devices={devices}
          defaultDir={newProjectDir}
          onCancel={() => setDialog(null)}
          onCreate={async (opts) => {
            const state = await api.project.newProject(opts);
            localStorage.setItem('mk:lastNewDir', opts.dir);
            setNewProjectDir(opts.dir);
            setDialog(null);
            pushToast('success', `已创建工程 ${state.data.name}`);
            void refreshInfo();
          }}
        />
      )}

      {dialog === 'options' && project && (
        <OptionsDialog
          project={project}
          devices={devices}
          toolchain={info?.toolchain ?? { ok: false, problems: [] }}
          onCancel={() => setDialog(null)}
          onChooseGcc={() => void api.toolchain.chooseGccDir().then((tc) => setInfo((i) => (i ? { ...i, toolchain: tc } : i)))}
          onChooseOcd={() => void api.toolchain.chooseOpenOcdExe().then((tc) => setInfo((i) => (i ? { ...i, toolchain: tc } : i)))}
          onRefreshToolchain={() => void api.toolchain.detect().then((tc) => setInfo((i) => (i ? { ...i, toolchain: tc } : i)))}
          onSave={async (data: ProjectFile) => {
            const saved = await api.project.save(data);
            setProject(saved);
            setMode(saved.data.download.mode);
            setDialog(null);
            pushToast('success', '工程选项已保存');
          }}
        />
      )}

      {dialog === 'about' && <AboutDialog onClose={() => setDialog(null)} />}

      <Toasts toasts={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />
    </div>
  );
}
