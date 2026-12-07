'use client';

import { useState } from 'react';
import { CheckCircle, ChevronDown, GraduationCap, Info, Sparkles, Wrench } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { useLanguage } from '@/lib/language-context';
import {
  countStructuredItems,
  getFacetChips,
  getStructuredSections,
  type RequirementSectionKey,
  type StructuredRequirements,
} from '@/lib/job-requirements-structure';

const SECTION_META: Record<
  RequirementSectionKey,
  { labelKey: string; icon: typeof CheckCircle; tone: string }
> = {
  responsibilities: {
    labelKey: 'jobDetail.responsibilities',
    icon: Wrench,
    tone: 'bg-zinc-900 dark:bg-white',
  },
  requirements: {
    labelKey: 'jobDetail.requirements',
    icon: CheckCircle,
    tone: 'bg-zinc-900 dark:bg-white',
  },
  preferred: {
    labelKey: 'jobDetail.niceToHave',
    icon: Sparkles,
    tone: 'bg-zinc-400 dark:bg-zinc-500',
  },
  physical: {
    labelKey: 'jobDetail.physicalRequirements',
    icon: Info,
    tone: 'bg-zinc-400 dark:bg-zinc-500',
  },
  benefits: {
    labelKey: 'jobDetail.benefits',
    icon: GraduationCap,
    tone: 'bg-zinc-400 dark:bg-zinc-500',
  },
};

const INITIAL_ITEMS = 6;

function SectionCard({
  sectionKey,
  items,
}: {
  sectionKey: RequirementSectionKey;
  items: string[];
}) {
  const { t } = useLanguage();
  const [expanded, setExpanded] = useState(false);
  const meta = SECTION_META[sectionKey];
  const Icon = meta.icon;
  const collapsible = items.length > INITIAL_ITEMS;
  const visible = collapsible && !expanded ? items.slice(0, INITIAL_ITEMS) : items;

  return (
    <Card className="mb-4 rounded-2xl border-zinc-200 shadow-none dark:border-zinc-800">
      <CardHeader className="pb-2">
        <CardTitle className="flex items-center gap-2 text-base">
          <span className="flex items-center gap-2 text-zinc-900 dark:text-zinc-50">
            <span
              className={`flex h-6 w-6 flex-shrink-0 items-center justify-center rounded-lg ${meta.tone}`}
            >
              <Icon className="h-3.5 w-3.5 text-white dark:text-zinc-900" />
            </span>
            {t(meta.labelKey)}
            <Badge
              variant="secondary"
              className="ml-1 bg-zinc-100 text-xs text-zinc-500 hover:bg-zinc-100 dark:bg-zinc-800 dark:text-zinc-400"
            >
              {items.length}
              {t('jobDetail.items')}
            </Badge>
          </span>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ul className="space-y-2">
          {visible.map((item, index) => (
            <li key={`${sectionKey}-${index}`} className="flex items-start gap-3">
              <CheckCircle className="mt-1 h-4 w-4 flex-shrink-0 text-zinc-300 dark:text-zinc-600" />
              <span className="text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">
                {item}
              </span>
            </li>
          ))}
        </ul>
        {collapsible && (
          <Button
            variant="ghost"
            className="mt-3 w-full text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? (
              <>
                <ChevronDown className="mr-1 h-4 w-4 rotate-180" />
                {t('jobDetail.collapse')}
              </>
            ) : (
              <>
                <ChevronDown className="mr-1 h-4 w-4" />
                {t('jobDetail.viewAllRequirements', { count: items.length })}
              </>
            )}
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

/**
 * Renders the parsed requirement sections plus the "can I apply" facet chips.
 * Returns null when the payload has no usable sections, so the caller keeps its
 * legacy rendering path.
 */
export function JobRequirementsStructured({
  structured,
}: {
  structured: StructuredRequirements | null | undefined;
}) {
  const { t } = useLanguage();
  const sections = getStructuredSections(structured);
  const chips = getFacetChips(structured, t);
  if (sections.length === 0 && chips.length === 0) return null;

  const total = countStructuredItems(sections);

  return (
    <div>
      {chips.length > 0 && (
        <Card className="mb-4 rounded-2xl border-zinc-200 shadow-none dark:border-zinc-800">
          <CardContent className="flex flex-wrap gap-2 py-4">
            {chips.map((chip) => (
              <div
                key={chip.key}
                className="flex items-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-50 px-3 py-1 dark:border-zinc-700 dark:bg-zinc-800/60"
              >
                <span className="text-xs text-zinc-400 dark:text-zinc-500">{chip.label}</span>
                <span className="text-xs font-medium text-zinc-700 dark:text-zinc-200">
                  {chip.value}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      )}
      {sections.map((section) => (
        <SectionCard key={section.key} sectionKey={section.key} items={section.items} />
      ))}
      {total > 0 && (
        <p className="mb-4 text-center text-xs text-zinc-400 dark:text-zinc-500">
          {t('jobDetail.structuredNote', { count: total })}
        </p>
      )}
    </div>
  );
}
