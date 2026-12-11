import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import { parseSponsorshipFromText } from '@/lib/job-sponsorship-parser';

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

// Sponsor 检测函数（委托高精度解析器，不再从 EEO/relocation/白名单猜测）
export function detectSponsorship(description: string, _company?: string): 'yes' | 'no' | 'unknown' {
  void _company;
  return parseSponsorshipFromText(description).state;
}
