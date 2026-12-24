import { decodeHtmlEntitiesDeep } from '@/lib/job-content';

const GENERIC_RESULT_PATTERN = /^(?:openings?|jobs?|careers?|opportunities|join\s+the\s+.+\s+team|explore\s+job\s+openings.*|current\s+vacancies|careers\s+listing|careers\s+on\s+jobs\s+board|linkedin\s+job\s+wrapping|poland\s+and\s+central-eastern\s+europe)$/i;

/**
 * Verified canonical brand names for ATS boards whose scraped title is a
 * generic phrase or marketing tagline instead of the employer's actual name.
 * Every mapping below was audited directly against live ATS boards (U1-1).
 */
const SOURCE_KEY_COMPANY_OVERRIDES: Record<string, string> = {
  'greenhouse:samsara': 'Samsara',
  'greenhouse:nebius': 'Nebius',
  'greenhouse:fivetran': 'Fivetran',
  'greenhouse:thirdbridge': 'Third Bridge',
  'greenhouse:artefactlinkedin': 'Artefact',
  'greenhouse:oneoncology': 'OneOncology',
  'greenhouse:bozzuto': 'Bozzuto',
  'greenhouse:cookunity': 'CookUnity',
  'greenhouse:fanduel': 'FanDuel',
  'greenhouse:optiverus': 'Optiver',
  'greenhouse:ensono': 'Ensono',
  'greenhouse:freedomcare': 'FreedomCare',
  'greenhouse:questdefensesystemssolutionsinc': 'Quest Defense Systems',
  'greenhouse:xebiacee': 'Xebia',
  'greenhouse:sambanovasystems': 'SambaNova Systems',
  'greenhouse:imafinancialgroup': 'IMA Financial Group',
  'greenhouse:morganfranklinconsultingllc': 'Highspring',
  'greenhouse:cordellcordell': 'Cordell & Cordell',
  'greenhouse:disco': 'DISCO',
  'greenhouse:dotmatics': 'Dotmatics',
  'greenhouse:epirus': 'Epirus',
  'greenhouse:twochairs': 'Two Chairs',
  'greenhouse:trinitylogistics': 'Trinity Logistics',
  'greenhouse:morsecorp': 'MORSE Corp',
  'greenhouse:spin': 'Spin',
  'greenhouse:preciselyinternationaljobs': 'Precisely',
  'greenhouse:netsage': 'NetSage',
  'greenhouse:nextiva': 'Nextiva',
  'greenhouse:spire': 'Spire Global',
  'greenhouse:cockroachlabs': 'Cockroach Labs',
  'greenhouse:o2epcminc': 'O2EPCM',
  'lever:wattpad': 'WEBTOON Entertainment',
  // Stage U4-5 audited flagship/subsidiary/regional alias boards
  'greenhouse:doordashcanada': 'DoorDash',
  'greenhouse:doordashaustralia': 'DoorDash',
  'greenhouse:alphasightsresumedrop': 'AlphaSights',
  'greenhouse:drwfr': 'DRW',
  'greenhouse:bgeinccampus': 'BGE, Inc',
  'greenhouse:wilsonelser': 'Wilson Elser',
  'greenhouse:acluinternships': 'ACLU',
  'greenhouse:linkedinjobs': 'Talon.One',
  'greenhouse:rithumliboard': 'Rithum',
  'greenhouse:thinkcellsoftware': 'think-cell',
  'greenhouse:exadelinc': 'Exadel',
  'greenhouse:neu': 'Fora',
  'greenhouse:episodesixlinkedin': 'Episode Six',
  'greenhouse:earlycareers-px': 'PhysicsX',
  'greenhouse:alkujobs': 'ALKU',
  'greenhouse:tubi-canada': 'Tubi',
  'greenhouse:formlabsinternships': 'Formlabs',
  'greenhouse:lincoln': 'Lincoln Property Company',
  'greenhouse:tegnainc': 'TEGNA',
  'greenhouse:cloudchamberfr': 'Cloud Chamber',
  'greenhouse:revloncorporate': 'Revlon',
  'greenhouse:revlonmanufacturing': 'Revlon',
  'greenhouse:neuraflash': 'NeuraFlash',
  'greenhouse:bolcomen': 'bol.com',
  'greenhouse:raft': 'Raft',
  'greenhouse:bluestaq': 'Bluestaq',
  'greenhouse:byd': 'BYD',
  'greenhouse:abinbev': 'AB InBev',
  'greenhouse:walleyecapital-external-fulltime': 'Walleye Capital',
  'greenhouse:iconiqhandshake': 'ICONIQ',
  'greenhouse:sevenroomsuk': 'SevenRooms',
  'greenhouse:azuritypharmaceuticals': 'Azurity Pharmaceuticals',
  'greenhouse:insurance': 'Alpha FMC',
  'greenhouse:studycontractors': 'Study.com',
  'greenhouse:onlinebirdsgmbhen': 'Online Birds GmbH',
  'greenhouse:arsys': 'Arsys',
  'greenhouse:rakutenmedicaljpn': 'Rakuten Medical',
  'greenhouse:ezcaterinc': 'ezCater',
  'greenhouse:zambold': 'KoBold Metals',
  'greenhouse:koboldmetalsdrc': 'KoBold Metals',
  'greenhouse:towerresearchcapital': 'Tower Research Capital',
};

function decodeCompanyEntities(value: string): string {
  return decodeHtmlEntitiesDeep(value)
    .replace(/<\/?[a-z][^>]{0,80}>/gi, ' ')
    .replace(/[\u00a0\u200b\ufeff]/g, ' ');
}

/**
 * Conservatively clean scraped webpage-title wrappers from company names
 * (e.g. "Explore Careers - TEGNA", "Careers — PsiQuantum",
 * "Job Board – Dexis", "Work at Samsara: Apply to open roles today",
 * "Find your role: Open positions at Nebius", "Open Positions - FanDuel").
 * When a verified `sourceKey` is provided, resolves completely generic board
 * titles (e.g. `greenhouse:optiverus` -> "Optiver"). Leaves ambiguous generic
 * titles unchanged when no verified override applies.
 */
export function normalizeCompanyName(raw: string, sourceKey?: string | null): string {
  const key = String(sourceKey ?? '').trim().toLowerCase();
  if (key && SOURCE_KEY_COMPANY_OVERRIDES[key]) {
    return SOURCE_KEY_COMPANY_OVERRIDES[key];
  }

  const original = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!original) return '';

  const decoded = decodeCompanyEntities(original).replace(/\s+/g, ' ').trim();
  let candidate = decoded;

  // Marketing tagline wrappers:
  // "Work at Samsara: Apply to open roles today" -> "Samsara"
  // "Find your role: Open positions at Nebius" -> "Nebius"
  // "Experience ownership, impact, and recognition at Fivetran" -> "Fivetran"
  // "Apply Online for Job Openings: OneOncology Career Application" -> "OneOncology"
  const workAtMatch = candidate.match(/^Work\s+at\s+([^:|\-–—]{2,48})(?:\s*[:|\-–—]\s*.+)?$/i);
  if (workAtMatch) {
    candidate = workAtMatch[1].trim();
  } else {
    const openAtMatch = candidate.match(/^(?:Find\s+your\s+role\s*:\s*Open\s+positions\s+at|Experience\s+.+?\s+at)\s+([^:|\-–—]{2,48})$/i);
    if (openAtMatch) {
      candidate = openAtMatch[1].trim();
    } else {
      const applyOnlineMatch = candidate.match(/^Apply\s+Online\s+for\s+Job\s+Openings\s*:\s*(.+?)\s+Career\s+Application$/i);
      if (applyOnlineMatch) {
        candidate = applyOnlineMatch[1].trim();
      }
    }
  }

  // Prefix form: "Explore Careers - TEGNA", "Careers — PsiQuantum",
  // "Job Board – Dexis", "Open Positions - FanDuel", "Job Openings - Spire Global",
  // "Current Openings - Highspring", "Current Openings At Cordell & Cordell Law Firm"
  const prefixMatch = candidate.match(
    /^(?:(?:Explore\s+)?Careers(?:\s+All\s+Open\s+Positions)?|Job\s+Board|Partner\s+Firms|Jobs|(?:Current\s+)?Open\s+Positions|(?:Current\s+)?Job\s+Openings|Current\s+Openings)\s*(?:[-–—|:]\s*|At\s+)(.+)$/i,
  );
  if (prefixMatch) {
    const stripped = prefixMatch[1].trim();
    if (stripped.length >= 2 && !GENERIC_RESULT_PATTERN.test(stripped)) {
      candidate = stripped;
    }
  } else {
    const bareOpenPos = candidate.match(/^Open\s+Positions\s+([A-Z][A-Za-z0-9&.'\-\s]{1,40})$/);
    if (bareOpenPos && !GENERIC_RESULT_PATTERN.test(bareOpenPos[1].trim())) {
      candidate = bareOpenPos[1].trim();
    }
  }

  // Suffix form: "Precisely International Jobs - Want to join our team? ...",
  // "Epirus Open Roles: Direct Your Energy", "Cockroach Labs - Open positions.",
  // "Spin - Job Board External", "VaynerMedia Careers - Explore Job Openings..."
  const intlJobsMatch = candidate.match(/^(.+?)\s+International\s+Jobs\s*[-–—|:]\s*.+$/i);
  if (intlJobsMatch && intlJobsMatch[1].trim().length >= 2) {
    candidate = intlJobsMatch[1].trim();
  } else {
    const suffixRolesMatch = candidate.match(/^(.+?)(?:\s*[-–—|:]\s*Open\s+positions\.?|\s+Open\s+Roles\s*[:\-–—|].+|\s*[-–—]\s*Job\s+Board\s+External)$/i);
    if (suffixRolesMatch && suffixRolesMatch[1].trim().length >= 2 && !GENERIC_RESULT_PATTERN.test(suffixRolesMatch[1].trim())) {
      candidate = suffixRolesMatch[1].trim();
    }
  }

  const suffixPageMatch = candidate.match(/^(.+?)\s+Careers\s+page$/i);
  if (suffixPageMatch) {
    const stripped = suffixPageMatch[1].trim();
    if (stripped.length >= 2 && !GENERIC_RESULT_PATTERN.test(stripped)) {
      candidate = stripped;
    }
  } else {
    const suffixMatch = candidate.match(/^(.+?)\s+Careers(?:\s*(?:[-–—|:]|&\s*Job\s+Openings)\s*.+)?$/i);
    if (suffixMatch) {
      const stripped = suffixMatch[1].trim();
      if (stripped.length >= 2 && !GENERIC_RESULT_PATTERN.test(stripped)) {
        candidate = stripped;
      }
    }
  }

  if (candidate.length < 2 || GENERIC_RESULT_PATTERN.test(candidate)) {
    return decoded || original;
  }
  return candidate;
}

export function getSourceKeyCompanyOverrides(): Readonly<Record<string, string>> {
  return SOURCE_KEY_COMPANY_OVERRIDES;
}
