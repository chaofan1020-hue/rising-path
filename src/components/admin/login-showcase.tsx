'use client';

import { Activity, Command, Database, Sparkles, Wallet } from 'lucide-react';
import { LiorvixMark } from '@/components/liorvix-mark';

const WORKSPACE_ROWS = [
  {
    code: 'OPS',
    title: '运营总览 · 24h 服务脉冲',
    meta: 'CORE TELEMETRY · 4 KPI + SLA',
    badge: 'READY',
    tone: 'lime',
    icon: Activity,
  },
  {
    code: 'JOB',
    title: '岗位与采集 · 分页监控工作台',
    meta: 'CATALOG · SYNC · REVIEW QUEUE',
    badge: 'SYNCED',
    tone: 'neutral',
    icon: Database,
  },
  {
    code: 'FIN',
    title: '面试基因 · 积分账本与审计',
    meta: 'DNA VERSIONING · LEDGER · RBAC',
    badge: 'AUDITED',
    tone: 'neutral',
    icon: Wallet,
  },
] as const;

const CAPABILITIES = [
  '六大核心工作区',
  '全链路审计追踪',
  '⌘K 全局快速跳转',
] as const;

export function AdminLoginShowcase() {
  return (
    <aside
      aria-label="Liorvix 运营控制台预览"
      className="relative hidden min-h-full flex-col justify-between overflow-hidden px-10 py-9 text-[#F4F7F5] lg:flex xl:px-14 xl:py-11"
      style={{
        background:
          'radial-gradient(88% 58% at 84% 12%, rgba(232, 254, 100, 0.16), transparent 62%), radial-gradient(66% 52% at 8% 92%, rgba(45, 212, 191, 0.10), transparent 58%), linear-gradient(160deg, #00272C 0%, #071E22 54%, #051316 100%)',
      }}
    >
      {/* Subtle architectural coordinate grid */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 opacity-35"
        style={{
          backgroundImage:
            'linear-gradient(rgba(255,255,255,0.055) 1px, transparent 1px), linear-gradient(90deg, rgba(255,255,255,0.055) 1px, transparent 1px)',
          backgroundSize: '44px 44px',
          maskImage: 'radial-gradient(72% 62% at 50% 42%, #000 32%, transparent 82%)',
        }}
      />

      {/* Top status eyebrow */}
      <div className="relative z-10 flex items-center justify-between text-[11px] font-mono tracking-[0.14em] text-white/45 uppercase">
        <span className="inline-flex items-center gap-2">
          <span className="h-1.5 w-1.5 rounded-full bg-[#E8FE64] shadow-[0_0_10px_#E8FE64]" />
          LIORVIX OPERATIONS · V2
        </span>
        <span>INTERNAL CONSOLE</span>
      </div>

      {/* Center architectural preview */}
      <div className="relative z-10 mx-auto my-auto w-full max-w-[460px] py-8">
        <div className="relative">
          {/* Main elevated preview card */}
          <div
            className="overflow-hidden rounded-2xl border border-white/12 bg-[#0B2327]/85 shadow-[0_32px_70px_-36px_rgba(0,0,0,0.88)] backdrop-blur-xl"
          >
            {/* Window header */}
            <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
              <div className="flex items-center gap-2">
                <span className="flex h-6 w-7 items-center justify-center rounded-md bg-white text-[#111111]">
                  <LiorvixMark className="h-2.5 w-5" />
                </span>
                <span className="font-mono text-[10px] tracking-[0.12em] text-white/75 uppercase">
                  CONSOLE WORKSPACE
                </span>
              </div>
              <span className="inline-flex items-center gap-1.5 rounded-full border border-[#E8FE64]/30 bg-[#E8FE64]/10 px-2.5 py-0.5 font-mono text-[9.5px] tracking-[0.1em] text-[#E8FE64]">
                <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[#E8FE64]" />
                RBAC ACTIVE
              </span>
            </div>

            {/* Mini metric ribbon */}
            <div className="grid grid-cols-3 divide-x divide-white/10 border-b border-white/10 bg-white/[0.02]">
              <div className="px-4 py-3">
                <div className="font-mono text-[9px] tracking-[0.1em] text-white/45 uppercase">WORKSPACES</div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="font-mono text-lg font-semibold text-white">06</span>
                  <span className="text-[10px] text-[#E8FE64]">精简架构</span>
                </div>
              </div>
              <div className="px-4 py-3">
                <div className="font-mono text-[9px] tracking-[0.1em] text-white/45 uppercase">SESSION</div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="font-mono text-lg font-semibold text-white">OTP</span>
                  <span className="text-[10px] text-white/55">单次码</span>
                </div>
              </div>
              <div className="px-4 py-3">
                <div className="font-mono text-[9px] tracking-[0.1em] text-white/45 uppercase">AUDIT</div>
                <div className="mt-1 flex items-baseline gap-1.5">
                  <span className="font-mono text-lg font-semibold text-white">100%</span>
                  <span className="text-[10px] text-white/55">留痕</span>
                </div>
              </div>
            </div>

            {/* Workspace rows */}
            <div className="divide-y divide-white/[0.07]">
              {WORKSPACE_ROWS.map((row) => {
                const Icon = row.icon;
                return (
                  <div key={row.code} className="flex items-center gap-3 px-4 py-3.5">
                    <div
                      className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border"
                      style={
                        row.tone === 'lime'
                          ? {
                              backgroundColor: 'rgba(232, 254, 100, 0.14)',
                              borderColor: 'rgba(232, 254, 100, 0.34)',
                              color: '#E8FE64',
                            }
                          : {
                              backgroundColor: 'rgba(255, 255, 255, 0.05)',
                              borderColor: 'rgba(255, 255, 255, 0.1)',
                              color: 'rgba(255, 255, 255, 0.8)',
                            }
                      }
                    >
                      <Icon className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-[13px] font-medium text-white/95">{row.title}</div>
                      <div className="mt-0.5 truncate font-mono text-[9.5px] tracking-[0.08em] text-white/45">
                        {row.meta}
                      </div>
                    </div>
                    <span
                      className="shrink-0 rounded-md px-2 py-0.5 font-mono text-[9.5px] tracking-[0.08em]"
                      style={
                        row.tone === 'lime'
                          ? { backgroundColor: '#E8FE64', color: '#071E22', fontWeight: 600 }
                          : { backgroundColor: 'rgba(255,255,255,0.07)', color: 'rgba(255,255,255,0.72)' }
                      }
                    >
                      {row.badge}
                    </span>
                  </div>
                );
              })}
            </div>

            {/* Sparkline footer */}
            <div className="flex items-center justify-between border-t border-white/10 bg-black/20 px-4 py-2.5">
              <span className="inline-flex items-center gap-1.5 font-mono text-[9.5px] tracking-[0.08em] text-white/45">
                <Sparkles className="h-3 w-3 text-[#E8FE64]" />
                ZERO-BLOCKING SSR · PAGINATED API
              </span>
              <div className="flex items-end gap-1" aria-hidden="true">
                {[42, 68, 54, 82, 74, 96, 88].map((h, i) => (
                  <span
                    key={i}
                    className="w-1 rounded-full"
                    style={{
                      height: `${Math.round((h / 100) * 16)}px`,
                      backgroundColor: i >= 5 ? '#E8FE64' : 'rgba(255,255,255,0.24)',
                    }}
                  />
                ))}
              </div>
            </div>
          </div>

          {/* Floating shortcut badge */}
          <div className="absolute -right-3 -bottom-4 hidden items-center gap-2.5 rounded-xl border border-white/15 bg-[#051316]/95 px-3.5 py-2.5 shadow-[0_22px_42px_-16px_rgba(0,0,0,0.85)] backdrop-blur-md xl:flex">
            <span className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#E8FE64]/15 text-[#E8FE64]">
              <Command className="h-3.5 w-3.5" />
            </span>
            <div>
              <div className="font-mono text-[10px] font-semibold tracking-[0.08em] text-[#E8FE64]">CTRL / ⌘ K</div>
              <div className="text-[10.5px] text-white/55">任意页面一键切换工作区</div>
            </div>
          </div>
        </div>

        {/* Editorial caption */}
        <div className="mt-10 space-y-3">
          <h2 className="text-[26px] leading-[1.22] font-semibold tracking-[-0.03em] text-white">
            清晰、克制、零卡顿的
            <span className="text-[#E8FE64]"> 运营指挥台</span>
          </h2>
          <p className="text-[13.5px] leading-relaxed text-white/62">
            将原 13 个分散页面收敛为六大高密度工作区，全链路分页缓存与按需加载，让每一次数据核查与风控决策都即时响应。
          </p>
          <div className="flex flex-wrap gap-2 pt-1">
            {CAPABILITIES.map((cap) => (
              <span
                key={cap}
                className="rounded-full border border-white/12 bg-white/[0.04] px-3 py-1 text-[11.5px] text-white/75"
              >
                {cap}
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Bottom telemetry bar */}
      <div className="relative z-10 flex items-center justify-between font-mono text-[10px] tracking-[0.14em] text-white/35 uppercase">
        <span>HTTPONLY SESSION · ORIGIN GUARD</span>
        <span>LIORVIX INFRA</span>
      </div>
    </aside>
  );
}
