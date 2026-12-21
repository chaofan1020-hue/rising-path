'use client';

import Link from 'next/link';
import {
  careerStageLabel,
  regionLabel,
  studentInitial,
  type AdminStudentIdentity,
} from '@/lib/admin-student-identity';

export function StudentIdentity({
  student,
  href,
  compact = false,
}: {
  student: AdminStudentIdentity;
  href?: string;
  compact?: boolean;
}) {
  const meta = [student.schoolName, regionLabel(student.preferredRegion), careerStageLabel(student.careerStage)]
    .filter(Boolean)
    .join(' · ');
  const showEmail = Boolean(student.emailHandle) && student.emailHandle !== student.displayName;
  const unnamed = student.nameSource === 'email' || student.nameSource === 'code' || student.nameSource === 'unknown';

  const content = (
    <div className="flex min-w-0 items-center gap-3">
      <span
        className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-xl text-xs font-bold"
        style={{ backgroundColor: '#0c1416', color: '#e6fc5c' }}
      >
        {student.avatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={student.avatarUrl} alt="" className="h-full w-full object-cover" />
        ) : (
          studentInitial(student.displayName)
        )}
      </span>
      <span className="min-w-0">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[13.5px] font-semibold" style={{ color: 'var(--ops-ink)' }}>
            {student.displayName}
          </span>
          {unnamed && student.nameSource === 'email' ? (
            <span
              className="shrink-0 rounded-md px-1.5 py-0.5 text-[11px] font-medium"
              style={{ backgroundColor: 'var(--ops-subtle)', color: 'var(--ops-muted)' }}
            >
              邮箱名
            </span>
          ) : null}
        </span>
        <span className="mt-0.5 block truncate font-mono text-xs" style={{ color: 'var(--ops-muted)' }}>
          {showEmail ? `${student.emailHandle} · ` : ''}
          {student.publicCode}
          {!compact && meta ? ` · ${meta}` : ''}
        </span>
      </span>
    </div>
  );

  if (!href) return content;
  return (
    <Link href={href} className="block min-w-0 rounded-lg">
      {content}
    </Link>
  );
}
