'use client';

import {
  Command,
  ExternalLink,
  LogOut,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Sun,
} from 'lucide-react';
import { LiorvixMark } from '@/components/liorvix-mark';
import { prefetchAdminUrl } from '@/lib/admin-client-cache';
import type { OpsNavSection, OpsRouteState, OpsViewId } from '@/lib/admin-nav';

function roleLabel(role: string | null): string {
  if (role === 'super_admin' || role === 'legacy_super_admin') return '超级管理员';
  if (role === 'content_admin') return '内容管理员';
  if (role === 'support_admin') return '支持管理员';
  return '管理员';
}

export function OpsLeftRailContent({
  compact,
  role,
  theme,
  activeView,
  sections,
  onNavigate,
  onToggleRail,
  onOpenCommand,
  onToggleTheme,
  onSignOut,
}: {
  compact: boolean;
  role: string | null;
  theme: 'light' | 'dark';
  activeView: OpsViewId;
  sections: OpsNavSection[];
  onNavigate: (next: OpsRouteState) => void;
  onToggleRail: () => void;
  onOpenCommand: () => void;
  onToggleTheme: () => void;
  onSignOut: () => void;
}) {
  return (
    <>
      <div className={compact ? 'flex flex-col items-center gap-2.5 px-2 py-3.5' : 'space-y-4 p-4'}>
        {compact ? (
          <>
            <button
              type="button"
              onClick={() => onNavigate({ view: 'overview' })}
              title="Liorvix 运营控制台"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
              style={{ backgroundColor: '#FFFFFF', color: '#111111' }}
            >
              <LiorvixMark className="h-3 w-5" />
            </button>
            <button
              type="button"
              onClick={onToggleRail}
              className="ops-rail-icon-btn hidden md:inline-flex"
              title="展开侧边栏"
              aria-label="展开侧边栏"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
            <button
              type="button"
              onClick={onOpenCommand}
              className="ops-rail-icon-btn"
              title="全局命令跳转 (Ctrl/⌘ + K)"
              aria-label="全局命令跳转"
            >
              <Search className="h-4 w-4" />
            </button>
          </>
        ) : (
          <>
            <div className="flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => onNavigate({ view: 'overview' })}
                className="flex min-w-0 items-center gap-3 text-left"
              >
                <span
                  className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
                  style={{ backgroundColor: '#FFFFFF', color: '#111111' }}
                >
                  <LiorvixMark className="h-3 w-5" />
                </span>
                <div className="min-w-0">
                  <div
                    className="font-display truncate text-[15px] font-bold tracking-tight"
                    style={{ color: 'var(--ops-rail-ink)' }}
                  >
                    Liorvix
                  </div>
                  <div className="truncate text-[11.5px]" style={{ color: 'var(--ops-rail-muted)' }}>
                    {roleLabel(role)}
                  </div>
                </div>
              </button>
              <button
                type="button"
                onClick={onToggleRail}
                className="ops-rail-icon-btn hidden md:inline-flex"
                title="收起侧边栏"
                aria-label="收起侧边栏"
              >
                <PanelLeftClose className="h-4 w-4" />
              </button>
            </div>

            <button
              type="button"
              onClick={onOpenCommand}
              className="flex h-10 w-full items-center justify-between rounded-xl border px-3 text-[13px]"
              style={{
                backgroundColor: 'var(--ops-rail-surface)',
                borderColor: 'var(--ops-rail-border)',
                color: 'var(--ops-rail-muted)',
              }}
              title="全局命令跳转 (Ctrl/⌘ + K)"
            >
              <span className="flex items-center gap-2.5 truncate">
                <Search className="h-4 w-4 shrink-0" />
                <span>快速搜索 / 跳转…</span>
              </span>
              <kbd
                className="inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 font-mono text-[11px]"
                style={{ backgroundColor: 'var(--ops-rail-hover)', color: 'var(--ops-rail-muted)' }}
              >
                <Command className="h-3 w-3" />K
              </kbd>
            </button>
          </>
        )}
      </div>

      <nav
        className={compact ? 'flex-1 space-y-2 overflow-y-auto px-2 py-2' : 'flex-1 space-y-6 overflow-y-auto px-3.5 py-2'}
        aria-label="运营导航"
      >
        {sections.map((sec, idx) => (
          <div key={sec.id}>
            {!compact ? (
              <div
                className="px-3 pb-2 text-[11px] font-semibold tracking-[0.08em] uppercase"
                style={{ color: 'var(--ops-rail-muted-2)' }}
              >
                {sec.label}
              </div>
            ) : idx > 0 ? (
              <div
                className="mx-auto my-2 h-px w-7"
                style={{ backgroundColor: 'var(--ops-rail-border)' }}
              />
            ) : null}
            <div className="space-y-1">
              {sec.items.map((item) => {
                const Icon = item.icon;
                const active = activeView === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    data-active={active ? 'true' : 'false'}
                    data-compact={compact ? 'true' : 'false'}
                    onMouseEnter={() => {
                      for (const u of item.prefetchUrls) prefetchAdminUrl(u);
                    }}
                    onClick={() => onNavigate({ view: item.id })}
                    className={`ops-rail-item ${compact ? '' : 'justify-between'}`}
                    title={compact ? `${item.label} (Alt+${item.shortcut})` : undefined}
                    aria-label={item.label}
                  >
                    <span className={compact ? 'flex items-center justify-center' : 'flex min-w-0 items-center gap-3'}>
                      <Icon className="h-[18px] w-[18px] shrink-0" />
                      {!compact ? <span className="truncate">{item.label}</span> : null}
                    </span>
                    {!compact ? (
                      <span className="font-mono text-[11px] opacity-45">{item.shortcut}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div
        className={
          compact
            ? 'flex flex-col items-center gap-2 border-t px-2 py-3'
            : 'flex items-center justify-between gap-2 border-t p-3.5'
        }
        style={{ borderColor: 'var(--ops-rail-border)' }}
      >
        {compact ? (
          <>
            <button
              type="button"
              onClick={onToggleTheme}
              className="ops-rail-icon-btn"
              title={theme === 'dark' ? '切换浅色模式' : '切换深色模式'}
              aria-label="切换明暗主题"
            >
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <a
              href="/app"
              target="_blank"
              rel="noreferrer"
              className="ops-rail-icon-btn"
              title="打开前台工作台"
              aria-label="打开前台工作台"
            >
              <ExternalLink className="h-4 w-4" />
            </a>
            <button
              type="button"
              onClick={onSignOut}
              className="ops-rail-icon-btn"
              title="退出登录"
              aria-label="退出登录"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </>
        ) : (
          <>
            <button type="button" onClick={onToggleTheme} className="ops-rail-btn" title="切换明暗主题">
              {theme === 'dark' ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
              <span>{theme === 'dark' ? '浅色' : '深色'}</span>
            </button>
            <a href="/app" target="_blank" rel="noreferrer" className="ops-rail-btn">
              <ExternalLink className="h-3.5 w-3.5" />前台
            </a>
            <button type="button" onClick={onSignOut} className="ops-rail-icon-btn" title="退出登录" aria-label="退出登录">
              <LogOut className="h-4 w-4" />
            </button>
          </>
        )}
      </div>
    </>
  );
}
