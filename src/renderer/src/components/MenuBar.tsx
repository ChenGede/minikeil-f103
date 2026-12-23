import { useEffect, useRef, useState } from 'react';
import type { DownloadMode } from '../../../shared/types';

export interface MenuBarProps {
  hasProject: boolean;
  mode: DownloadMode;
  busyBuild: boolean;
  busyDownload: boolean;
  recentProjects: string[];
  pinoutOpen: boolean;
  assistantOpen: boolean;
  onAction: (action: string) => void;
}

interface Item {
  label?: string;
  action?: string;
  shortcut?: string;
  sep?: boolean;
  checked?: boolean;
  disabled?: boolean;
  danger?: boolean;
}

export function MenuBar(props: MenuBarProps): React.JSX.Element {
  const { hasProject, mode, busyBuild, busyDownload, recentProjects, pinoutOpen, assistantOpen, onAction } = props;
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenu) return;
    const onDocDown = (e: MouseEvent): void => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpenMenu(null);
    };
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpenMenu(null);
    };
    document.addEventListener('mousedown', onDocDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [openMenu]);

  const recentItems: Item[] = recentProjects.slice(0, 6).map((p) => ({
    label: `最近：${p}`,
    action: `open-recent:${p}`
  }));

  const menus: { name: string; items: Item[] }[] = [
    {
      name: '文件',
      items: [
        { label: '新建工程…', action: 'new', shortcut: 'Ctrl+N' },
        { label: '打开工程…', action: 'open', shortcut: 'Ctrl+O' },
        { label: '导入 Cube 工程目录…', action: 'import' },
        { label: '打开示例工程（stm32-pc13）', action: 'demo' },
        { sep: true },
        ...(recentItems.length ? [{ label: '最近打开', disabled: true } as Item, ...recentItems, { sep: true } as Item] : []),
        { label: '保存当前文件', action: 'save', shortcut: 'Ctrl+S', disabled: !hasProject },
        { label: '关闭工程', action: 'close', disabled: !hasProject },
        { sep: true },
        { label: '退出', action: 'exit' }
      ]
    },
    {
      name: '编辑',
      items: [
        { label: '保存当前文件', action: 'save', shortcut: 'Ctrl+S', disabled: !hasProject },
        { sep: true },
        { label: '只支持基础文本编辑与 C 语法高亮', disabled: true }
      ]
    },
    {
      name: '视图',
      items: [
        { label: '代码编辑', action: 'code', checked: !pinoutOpen, disabled: !hasProject },
        { label: '图形化引脚配置', action: 'pinout', checked: pinoutOpen, disabled: !hasProject },
        { sep: true },
        { label: 'AI 助手', action: 'assistant', checked: assistantOpen, disabled: !hasProject },
        { label: 'AI 助手设置…', action: 'assistantSettings', disabled: !hasProject },
        { sep: true },
        { label: '构建输出', action: 'tab-build' },
        { label: '问题列表', action: 'tab-problems' },
        { label: '下载日志', action: 'tab-download' }
      ]
    },
    {
      name: '工程',
      items: [
        { label: '添加源文件…', action: 'addFiles', disabled: !hasProject },
        { label: '移除当前文件', action: 'removeFile', disabled: !hasProject },
        { sep: true },
        { label: '图形化引脚配置…', action: 'pinout', disabled: !hasProject },
        { label: '工程选项…', action: 'options', disabled: !hasProject }
      ]
    },
    {
      name: '构建',
      items: [
        { label: `构建（${mode === 'sram' ? 'SRAM' : 'Flash'}）`, action: 'build', shortcut: 'F7', disabled: !hasProject || busyBuild },
        { label: '重新构建', action: 'rebuild', shortcut: 'Shift+F7', disabled: !hasProject || busyBuild },
        { label: '清理构建产物', action: 'clean', disabled: !hasProject || busyBuild },
        { sep: true },
        { label: '停止构建', action: 'cancelBuild', disabled: !busyBuild }
      ]
    },
    {
      name: '下载',
      items: [
        { label: 'Flash 模式', action: 'mode-flash', checked: mode === 'flash' },
        { label: 'SRAM 模式', action: 'mode-sram', checked: mode === 'sram' },
        { sep: true },
        { label: `下载到目标（${mode === 'sram' ? 'SRAM' : 'Flash'}）`, action: 'download', shortcut: 'F8', disabled: !hasProject || busyDownload },
        { label: '停止下载', action: 'cancelDownload', disabled: !busyDownload },
        { sep: true },
        { label: '探测目标芯片', action: 'probe', disabled: !hasProject || busyDownload }
      ]
    },
    {
      name: '帮助',
      items: [
        { label: '快速上手 / 关于', action: 'about' },
        { label: '打开工作区目录', action: 'openWorkspace' }
      ]
    }
  ];

  const run = (item: Item): void => {
    if (item.disabled || !item.action) return;
    setOpenMenu(null);
    onAction(item.action);
  };

  return (
    <div className="menubar" ref={rootRef}>
      <div className="menubar-brand" title="MiniKeil-F103">
        <span className="brand-mark">MK</span>
        <span className="brand-name">MiniKeil-F103</span>
      </div>
      {menus.map((menu) => (
        <div key={menu.name} className={`menu-root ${openMenu === menu.name ? 'open' : ''}`}>
          <button
            type="button"
            className="menu-title"
            onClick={() => setOpenMenu(openMenu === menu.name ? null : menu.name)}
            onMouseEnter={() => {
              if (openMenu) setOpenMenu(menu.name);
            }}
          >
            {menu.name}
          </button>
          {openMenu === menu.name && (
            <div className="menu-dropdown" role="menu">
              {menu.items.map((item, idx) =>
                item.sep ? (
                  <div key={idx} className="menu-sep" />
                ) : (
                  <button
                    key={idx}
                    type="button"
                    role="menuitem"
                    className={`menu-item ${item.disabled ? 'disabled' : ''} ${item.danger ? 'danger' : ''}`}
                    disabled={item.disabled}
                    onClick={() => run(item)}
                  >
                    <span className="menu-check">{item.checked ? '●' : ''}</span>
                    <span className="menu-label">{item.label}</span>
                    <span className="menu-shortcut">{item.shortcut ?? ''}</span>
                  </button>
                )
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
