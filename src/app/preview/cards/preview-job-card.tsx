'use client';

/**
 * Preview-only shell: the preview page is a Server Component and therefore cannot
 * hand event handlers to <JobCard>. This wrapper supplies no-op actions so the
 * hover affordances (save / add) are visible during design review.
 */

import { JobCard, type JobCardProps } from '@/components/job-card';

export function PreviewJobCard(props: JobCardProps) {
  return (
    <JobCard
      {...props}
      onFavorite={() => {}}
      onAdd={() => {}}
    />
  );
}
