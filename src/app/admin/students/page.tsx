'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowUpRight, Loader2, Search, Trash2, Users } from 'lucide-react';
import { AdminPageShell } from '@/components/admin/page-shell';
import {
  AdminBanner,
  AdminEmptyState,
  AdminPagination,
  AdminSectionCard,
  AdminTableSkeleton,
} from '@/components/admin/ui-primitives';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { useAdminPermissions } from '@/components/admin-shell';
import { StudentIdentity } from '@/components/admin/student-identity';
import { ADMIN_PERMISSIONS } from '@/lib/admin-permission-constants';
import { identityFromDirectoryRow, studentPublicCode } from '@/lib/admin-student-identity';

type Student = {
  user_id: string;
  public_code?: string;
  display_name: string;
  resume_name?: string | null;
  email_local?: string | null;
  email_domain?: string | null;
  avatar_url?: string | null;
  school_name?: string | null;
  preferred_region?: string | null;
  career_stage?: string | null;
  created_at: string;
  resume_count: number;
  application_count: number;
  interview_count: number;
  ai_match_count: number;
  ai_call_count: number;
  total_tokens: number;
  last_activity_at: string;
};

const PAGE_SIZE = 25;
const fmt = (value: number) => new Intl.NumberFormat('zh-CN').format(Number(value || 0));

function relativeTime(value: string) {
  const delta = Date.now() - new Date(value).getTime();
  const minutes = Math.round(delta / 60000);
  if (minutes < 1) return '刚刚';
  if (minutes < 60) return `${minutes} 分钟前`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} 小时前`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} 天前`;
  return new Date(value).toLocaleDateString('zh-CN');
}

export default function AdminStudentsPage() {
  const { loading: permissionsLoading, hasPermission } = useAdminPermissions();
  const allowed = hasPermission(ADMIN_PERMISSIONS.usersRead);
  const canDelete = hasPermission(ADMIN_PERMISSIONS.usersWrite);
  const [students, setStudents] = useState<Student[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState('recent_activity');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [pendingDelete, setPendingDelete] = useState<Student | null>(null);
  const [confirmCode, setConfirmCode] = useState('');
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState('');

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setPage(1);
      setSearch(searchInput);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    if (permissionsLoading || !allowed) return;
    let cancelled = false;
    setLoading(true);
    setError('');
    const params = new URLSearchParams({ page: String(page), pageSize: String(PAGE_SIZE), sort });
    if (search) params.set('search', search);
    void fetch(`/api/admin/students?${params.toString()}`, { cache: 'no-store' })
      .then(async (response) => {
        const json = await response.json();
        if (!response.ok) throw new Error(json.error?.message || '加载学员目录失败');
        if (!cancelled) {
          setStudents(json.data || []);
          setTotal(Number(json.meta?.total || 0));
        }
      })
      .catch((reason: unknown) => {
        if (!cancelled) {
          setStudents([]);
          setTotal(0);
          setError(reason instanceof Error ? reason.message : '加载学员目录失败');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [allowed, page, permissionsLoading, search, sort]);

  const deleteStudent = async () => {
    if (!pendingDelete) return;
    setDeleting(true);
    setDeleteError('');
    try {
      const response = await fetch(`/api/admin/students/${encodeURIComponent(pendingDelete.user_id)}`, {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmCode }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error?.message || '删除学员失败');
      setStudents((current) => current.filter((item) => item.user_id !== pendingDelete.user_id));
      setTotal((value) => Math.max(0, value - 1));
      setPendingDelete(null);
      setConfirmCode('');
    } catch (reason) {
      setDeleteError(reason instanceof Error ? reason.message : '删除学员失败');
    } finally {
      setDeleting(false);
    }
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <AdminPageShell
      title="学员管理"
      description="支持按姓名、邮箱、院校或短码检索；点击任意学员进入简历、面试与积分工作台"
      permission={ADMIN_PERMISSIONS.usersRead}
    >
      <div className="space-y-4">
        {error && <AdminBanner tone="error" message={error} onDismiss={() => setError('')} />}

        <AdminSectionCard
          noPadding
          title={`学员目录（${fmt(total)}）`}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative w-56 sm:w-64">
                <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5" style={{ color: 'var(--admin-muted-2)' }} />
                <Input
                  value={searchInput}
                  onChange={(e) => setSearchInput(e.target.value)}
                  placeholder="搜姓名 / 邮箱 / 学校 / 短码"
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <Select
                value={sort}
                onValueChange={(v) => {
                  setSort(v);
                  setPage(1);
                }}
              >
                <SelectTrigger className="h-8 w-36 text-xs">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="recent_activity">按最近活跃</SelectItem>
                  <SelectItem value="newest">按注册时间</SelectItem>
                  <SelectItem value="tokens">按 AI 消耗</SelectItem>
                  <SelectItem value="applications">按投递数</SelectItem>
                </SelectContent>
              </Select>
            </div>
          }
        >
          {loading ? (
            <AdminTableSkeleton rows={8} cols={6} />
          ) : students.length === 0 ? (
            <AdminEmptyState
              icon={<Users className="h-5 w-5" />}
              title="没有匹配的学员"
              description="尝试缩短关键词，或清空搜索条件查看全部记录。"
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[780px] text-sm">
                <thead>
                  <tr className="text-left">
                    <th className="px-5 py-2.5">学员身份</th>
                    <th className="px-4 py-2.5 text-right">简历</th>
                    <th className="px-4 py-2.5 text-right">面试</th>
                    <th className="px-4 py-2.5 text-right">投递</th>
                    <th className="px-4 py-2.5 text-right">AI 调用</th>
                    <th className="px-4 py-2.5 text-right">最近活跃</th>
                    <th className="px-5 py-2.5 text-right">操作</th>
                  </tr>
                </thead>
                <tbody>
                  {students.map((student) => (
                    <tr key={student.user_id}>
                      <td className="px-5 py-3">
                        <StudentIdentity
                          student={identityFromDirectoryRow(student)}
                          href={`/admin/students/${encodeURIComponent(student.user_id)}`}
                        />
                      </td>
                      <td className="px-4 py-3 text-right tabular-nums">{fmt(student.resume_count)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{fmt(student.interview_count)}</td>
                      <td className="px-4 py-3 text-right tabular-nums">{fmt(student.application_count)}</td>
                      <td className="px-4 py-3 text-right tabular-nums" style={{ color: 'var(--admin-muted)' }}>
                        {fmt(student.ai_call_count)}
                      </td>
                      <td className="px-4 py-3 text-right text-xs tabular-nums" style={{ color: 'var(--admin-muted)' }}>
                        {relativeTime(student.last_activity_at || student.created_at)}
                      </td>
                      <td className="px-5 py-3 text-right">
                        <div className="inline-flex items-center gap-1">
                          <Button variant="ghost" size="sm" className="h-7 px-2 text-xs" asChild>
                            <Link href={`/admin/students/${encodeURIComponent(student.user_id)}`}>
                              详情
                              <ArrowUpRight className="ml-1 h-3 w-3" />
                            </Link>
                          </Button>
                          {canDelete && (
                            <Button
                              variant="ghost"
                              size="sm"
                              className="h-7 w-7 p-0 text-rose-600 hover:text-rose-700"
                              onClick={() => {
                                setPendingDelete(student);
                                setConfirmCode('');
                                setDeleteError('');
                              }}
                              title="删除学员账号"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          <AdminPagination
            page={page}
            totalPages={totalPages}
            total={total}
            label="名学员"
            onPageChange={setPage}
            disabled={loading}
          />
        </AdminSectionCard>
      </div>

      <AlertDialog open={Boolean(pendingDelete)} onOpenChange={(open) => { if (!open) setPendingDelete(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认永久删除该学员账号？</AlertDialogTitle>
            <AlertDialogDescription>
              将清除其简历、面试记录与认证身份且无法撤销。请输入短码{' '}
              <strong className="font-mono">{pendingDelete ? (pendingDelete.public_code || studentPublicCode(pendingDelete.user_id)) : ''}</strong>{' '}
              以确认操作。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-2 py-2">
            <Label htmlFor="delete-confirm-code" className="text-xs">确认短码</Label>
            <Input
              id="delete-confirm-code"
              value={confirmCode}
              onChange={(e) => setConfirmCode(e.target.value)}
              placeholder="输入上方短码"
            />
            {deleteError && <p className="text-xs text-rose-600">{deleteError}</p>}
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => {
                e.preventDefault();
                void deleteStudent();
              }}
              disabled={deleting || !confirmCode.trim()}
              className="bg-rose-600 text-white hover:bg-rose-700"
            >
              {deleting ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : null}
              确认删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </AdminPageShell>
  );
}
