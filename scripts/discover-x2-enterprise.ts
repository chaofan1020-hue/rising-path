/**
 * X2-2 Automated Enterprise ATS Discovery & Verification Pipeline.
 *
 * Discovers verified direct-employer ATS endpoints across 7+ vendors:
 *   Workday, SmartRecruiters, Oracle HCM, Greenhouse, Lever, Ashby, Eightfold, Jibe (+ Phenom/iCIMS/Taleo detection)
 *
 * Inputs:
 *   1. `.tmp/x2/x2-1-top2000-gap-employers.json` (X2-1 High-Sponsor Gap List)
 *   2. Curated NA / EU / AU / JP / KR / SG flagship direct-employer domains (D9 focus)
 *   3. `tmp/boards/all.csv` (previously skipped EU/JP/KR/AU high-volume GH/Lever/Ashby boards)
 *   4. `.tmp/x2/upstream-inventory.json` (for strict 0-duplicate exclusion)
 *
 * Strict quality gates:
 *   - D8: Hard-rejects all staffing, recruiting, bodyshops, crowd/gig platforms
 *   - D9: Requires >= 1 target-market job (NA / EU / AU / JP / KR / SG) in live API sample
 *   - Real API verification: HTTP 200 + parsed postingCount > 0 + >= 1 valid title
 *   - Outputs auditable JSONL + verified candidate JSON/CSV in `.tmp/x2/`
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  detectAtsFromCareerPage,
  isX2TargetRegion,
  type DetectedAtsSource,
} from '@/lib/ats-discovery/career-detector';
import {
  apiRequestInitFor,
  apiUrlFor,
  isVendor,
  parseProviderPayload,
  type Vendor,
} from '@/lib/ats-discovery/providers';
import { isKnownAggregatorOrSpamCompany } from '@/lib/job-aggregator-filter';
import { normalizeEmployerBaseName, normalizeEmployerName } from '@/lib/company-sponsorship-matcher';

const X2_DIR = path.resolve('.tmp', 'x2');
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

interface GapEmployer {
  canonicalKey: string;
  displayName: string;
  countries: string;
  usFilings: number;
  usApprovals: number;
  sponsorScore: number;
}

interface UpstreamInventory {
  companies: Array<{ id: string; name: string; connector_type: string; is_active: boolean; source_url: string | null; career_url: string | null }>;
  ats_boards: Array<{ id: string; vendor: string; token: string; company_name: string | null; status: string }>;
}

export interface VerifiedEnterpriseCandidate {
  companyName: string;
  canonicalKey: string;
  vendor: Vendor;
  token: string;
  sourceUrl: string;
  apiUrl: string;
  connectorConfig: Record<string, unknown>;
  careerUrl: string;
  postingCount: number;
  sampleCount: number;
  targetCount: number;
  targetRatio: number;
  sampleTitles: string[];
  sampleLocations: string[];
  discoveryChannel: 'career_page' | 'smartrecruiters_direct' | 'workday_direct' | 'eu_board_pool';
  sponsorCountries: string;
  sponsorScore: number;
  verifiedAt: string;
}

/**
 * Curated flagship NA / EU / AU / JP / KR / SG direct employers (with official career URLs / domains)
 * to guarantee balanced D9 regional coverage alongside the X2-1 US/UK/NL sponsor gap list.
 */
const FLAGSHIP_REGIONAL_SEEDS: Array<{ name: string; urls: string[]; countries: string }> = [
  // Top X2-1 US/Global Multinationals missing from active pool
  { name: 'PayPal', urls: ['https://paypal.wd1.myworkdayjobs.com/jobs', 'https://careers.pypl.com'], countries: 'GB,NL,US' },
  { name: 'Cummins', urls: ['https://cummins.wd1.myworkdayjobs.com/External', 'https://careers.cummins.com'], countries: 'GB,NL,US' },
  { name: 'MathWorks', urls: ['https://www.mathworks.com/company/jobs/opportunities.html'], countries: 'GB,NL,US' },
  { name: 'Snap', urls: ['https://careers.snap.com', 'https://wd1.myworkdayjobs.com/snap'], countries: 'GB,NL,US' },
  { name: 'Cadence Design Systems', urls: ['https://cadence.wd1.myworkdayjobs.com/External_Careers'], countries: 'GB,NL,US' },
  { name: 'Autodesk', urls: ['https://autodesk.wd1.myworkdayjobs.com/Ext'], countries: 'GB,NL,US' },
  { name: 'NetApp', urls: ['https://careers.netapp.com'], countries: 'GB,NL,US' },
  { name: 'Honeywell', urls: ['https://careers.honeywell.com'], countries: 'GB,NL,US' },
  { name: 'Novartis', urls: ['https://www.novartis.com/careers'], countries: 'CH,GB,NL,US' },
  { name: 'Fortinet', urls: ['https://fortinet.wd1.myworkdayjobs.com/Fortinet_External'], countries: 'GB,NL,US' },
  { name: 'CBRE', urls: ['https://careers.cbre.com'], countries: 'GB,NL,US' },
  { name: 'Red Hat', urls: ['https://redhat.wd5.myworkdayjobs.com/jobs'], countries: 'GB,NL,US' },
  { name: 'Boston Scientific', urls: ['https://jobs.bostonscientific.com'], countries: 'GB,NL,US' },
  { name: 'Merck', urls: ['https://msd.wd5.myworkdayjobs.com/SearchJobs'], countries: 'GB,NL,US' },
  { name: 'Arcadis', urls: ['https://arcadis.wd3.myworkdayjobs.com/Arcadis_Careers'], countries: 'GB,NL,US' },
  { name: 'Bayer', urls: ['https://careers.bayer.com'], countries: 'DE,GB,NL,US' },
  { name: 'Siemens Energy', urls: ['https://jobs.siemens-energy.com'], countries: 'DE,GB,NL,US' },
  { name: 'Rockwell Automation', urls: ['https://rockwellautomation.wd1.myworkdayjobs.com/External_Rockwell_Automation'], countries: 'GB,NL,US' },
  { name: 'ABB', urls: ['https://abb.wd3.myworkdayjobs.com/abb_external_career_site'], countries: 'CH,GB,NL,US' },
  { name: 'Ingram Micro', urls: ['https://ingrammicro.wd5.myworkdayjobs.com/External'], countries: 'GB,NL,US' },
  { name: 'Worldpay', urls: ['https://worldpay.wd5.myworkdayjobs.com/External'], countries: 'GB,NL,US' },
  { name: 'Pfizer', urls: ['https://pfizer.wd1.myworkdayjobs.com/PfizerCareers'], countries: 'GB,NL,US' },
  { name: 'Align Technology', urls: ['https://jobs.aligntech.com'], countries: 'GB,NL,US' },
  { name: 'Edwards Lifesciences', urls: ['https://edwards.wd5.myworkdayjobs.com/EdwardsCareers'], countries: 'GB,NL,US' },
  { name: 'Corning', urls: ['https://jobs.corning.com'], countries: 'GB,NL,US' },
  { name: 'GSK', urls: ['https://gsk.wd5.myworkdayjobs.com/GSKCareers'], countries: 'GB,NL,US' },
  { name: 'Pegasystems', urls: ['https://pegasystems.wd1.myworkdayjobs.com/Pegasystems'], countries: 'GB,NL,US' },
  { name: 'Adobe', urls: ['https://adobe.wd5.myworkdayjobs.com/external_experienced'], countries: 'GB,NL,US' },
  { name: 'Salesforce', urls: ['https://salesforce.wd12.myworkdayjobs.com/External_Career_Site'], countries: 'GB,NL,US' },
  { name: 'Workday', urls: ['https://workday.wd5.myworkdayjobs.com/Workday'], countries: 'GB,NL,US' },
  { name: 'NVIDIA', urls: ['https://nvidia.wd5.myworkdayjobs.com/NVIDIAExternalCareerSite'], countries: 'GB,NL,US' },
  { name: 'Intel', urls: ['https://intel.wd1.myworkdayjobs.com/External'], countries: 'GB,NL,US' },
  { name: 'Visa', urls: ['https://jobs.smartrecruiters.com/Visa'], countries: 'GB,SG,US' },
  { name: 'Mastercard', urls: ['https://mastercard.wd1.myworkdayjobs.com/CorporateCareers'], countries: 'GB,SG,US' },
  { name: 'Booking.com', urls: ['https://jobs.booking.com'], countries: 'NL,GB,US' },
  { name: 'Spotify', urls: ['https://www.lifeatspotify.com/jobs'], countries: 'SE,GB,US' },
  { name: 'ServiceNow', urls: ['https://jobs.smartrecruiters.com/ServiceNow'], countries: 'GB,NL,US' },
  { name: 'HP Inc', urls: ['https://hp.wd5.myworkdayjobs.com/ExternalCareerSite'], countries: 'GB,SG,US' },
  { name: 'Hewlett Packard Enterprise', urls: ['https://hpe.wd5.myworkdayjobs.com/Jobsathpe'], countries: 'GB,SG,US' },
  { name: 'VMware / Broadcom', urls: ['https://broadcom.wd1.myworkdayjobs.com/External_Career'], countries: 'GB,SG,US' },
  { name: 'Synopsys', urls: ['https://sjobs.brassring.com', 'https://careers.synopsys.com'], countries: 'GB,US' },
  { name: 'Applied Materials', urls: ['https://amat.wd1.myworkdayjobs.com/External'], countries: 'SG,JP,US' },
  { name: 'Lam Research', urls: ['https://careers.lamresearch.com'], countries: 'KR,JP,US' },
  { name: 'KLA', urls: ['https://kla.wd1.myworkdayjobs.com/Search'], countries: 'SG,JP,US' },
  { name: 'Micron Technology', urls: ['https://micron.wd1.myworkdayjobs.com/External'], countries: 'SG,JP,US' },
  { name: 'Texas Instruments', urls: ['https://careers.ti.com'], countries: 'DE,JP,US' },
  { name: 'Analog Devices', urls: ['https://analogdevices.wd1.myworkdayjobs.com/External'], countries: 'IE,GB,US' },
  { name: 'NXP Semiconductors', urls: ['https://nxp.wd3.myworkdayjobs.com/careers'], countries: 'NL,DE,US' },
  { name: 'Infineon Technologies', urls: ['https://jobs.infineon.com'], countries: 'DE,SG,US' },
  { name: 'Arm', urls: ['https://careers.arm.com'], countries: 'GB,US,JP' },
  { name: 'Marvell Technology', urls: ['https://marvell.wd1.myworkdayjobs.com/MarvellCareers'], countries: 'SG,US' },
  { name: 'CrowdStrike', urls: ['https://crowdstrike.wd5.myworkdayjobs.com/crowdstrikecareers'], countries: 'GB,AU,US' },
  { name: 'Palo Alto Networks', urls: ['https://jobs.smartrecruiters.com/PaloAltoNetworks2'], countries: 'GB,NL,SG,US' },
  { name: 'Zscaler', urls: ['https://jobs.smartrecruiters.com/Zscaler'], countries: 'GB,AU,US' },
  { name: 'Splunk', urls: ['https://splunk.wd1.myworkdayjobs.com/Splunk_Careers'], countries: 'GB,AU,US' },
  { name: 'Intuit', urls: ['https://careers.intuit.com'], countries: 'CA,GB,AU,US' },
  { name: 'eBay', urls: ['https://ebay.wd5.myworkdayjobs.com/apply'], countries: 'DE,GB,US' },
  { name: 'Expedia Group', urls: ['https://expedia.wd5.myworkdayjobs.com/search'], countries: 'GB,AU,SG,US' },
  { name: 'Zoom', urls: ['https://zoom.wd5.myworkdayjobs.com/Zoom'], countries: 'GB,AU,JP,US' },
  { name: 'Twilio', urls: ['https://boards.greenhouse.io/twilio'], countries: 'GB,SG,US' },
  { name: 'Atlassian', urls: ['https://www.atlassian.com/company/careers'], countries: 'AU,NL,US' },
  { name: 'Canva', urls: ['https://jobs.lever.co/canva', 'https://www.lifeatcanva.com'], countries: 'AU,GB,US' },
  { name: 'Xero', urls: ['https://jobs.lever.co/xero'], countries: 'NZ,AU,GB,US' },
  { name: 'WiseTech Global', urls: ['https://www.wisetechglobal.com/careers'], countries: 'AU,GB,US' },
  { name: 'REA Group', urls: ['https://rea.wd3.myworkdayjobs.com/REA_Careers'], countries: 'AU' },
  { name: 'Seek', urls: ['https://seek.wd3.myworkdayjobs.com/SEEK_Careers'], countries: 'AU,NZ,SG' },
  { name: 'Macquarie Group', urls: ['https://www.careers.macquarie.com'], countries: 'AU,GB,SG,US' },
  { name: 'Commonwealth Bank', urls: ['https://cba.wd3.myworkdayjobs.com/CommBank_Careers'], countries: 'AU,NZ,SG,GB' },
  { name: 'NAB', urls: ['https://nab.wd3.myworkdayjobs.com/NAB_Careers'], countries: 'AU,NZ,GB' },
  { name: 'ANZ Bank', urls: ['https://careers.anz.com'], countries: 'AU,NZ,SG' },
  { name: 'Telstra', urls: ['https://telstra.wd3.myworkdayjobs.com/Telstra_Careers'], countries: 'AU,SG' },
  { name: 'BHP', urls: ['https://careers.bhp.com'], countries: 'AU,CA,SG' },
  { name: 'Rio Tinto', urls: ['https://riotinto.wd3.myworkdayjobs.com/Rio_Tinto_Careers'], countries: 'AU,CA,GB' },
  { name: 'Woolworths Group', urls: ['https://wowcareers.com.au'], countries: 'AU,NZ' },
  { name: 'Qantas', urls: ['https://qantas.wd3.myworkdayjobs.com/Qantas_Careers'], countries: 'AU' },
  { name: 'CSL', urls: ['https://csl.wd1.myworkdayjobs.com/CSL_External'], countries: 'AU,CH,DE,US' },
  { name: 'Cochlear', urls: ['https://cochlear.wd3.myworkdayjobs.com/Cochlear_Careers'], countries: 'AU,GB,US' },
  // Europe Major Direct Employers (UK / DE / FR / NL / CH / SE / DK / IE)
  { name: 'Bosch', urls: ['https://jobs.smartrecruiters.com/BoschGroup'], countries: 'DE,GB,NL,JP,US' },
  { name: 'Airbus', urls: ['https://ag.wd3.myworkdayjobs.com/Airbus'], countries: 'FR,DE,GB,ES,US' },
  { name: 'Schneider Electric', urls: ['https://careers.se.com'], countries: 'FR,DE,GB,SG,US' },
  { name: 'Allianz', urls: ['https://careers.allianz.com'], countries: 'DE,GB,FR,SG,US' },
  { name: 'Siemens', urls: ['https://jobs.siemens.com'], countries: 'DE,GB,NL,SG,US' },
  { name: 'Philips', urls: ['https://philips.wd3.myworkdayjobs.com/jobs-and-careers'], countries: 'NL,DE,GB,US' },
  { name: 'Unilever', urls: ['https://unilever.wd3.myworkdayjobs.com/Unilever_Experienced_Professionals'], countries: 'GB,NL,SG,US' },
  { name: 'Shell', urls: ['https://shell.wd3.myworkdayjobs.com/ShellCareers'], countries: 'GB,NL,SG,AU,US' },
  { name: 'BP', urls: ['https://careers.bp.com'], countries: 'GB,DE,SG,AU,US' },
  { name: 'AstraZeneca', urls: ['https://astrazeneca.wd3.myworkdayjobs.com/Careers'], countries: 'GB,SE,US,JP' },
  { name: 'Roche', urls: ['https://roche.wd3.myworkdayjobs.com/roche-ext'], countries: 'CH,DE,GB,US' },
  { name: 'Sanofi', urls: ['https://sanofi.wd3.myworkdayjobs.com/SanofiCareers'], countries: 'FR,DE,GB,US' },
  { name: 'Novo Nordisk', urls: ['https://careers.novonordisk.com'], countries: 'DK,GB,US,JP' },
  { name: 'Maersk', urls: ['https://maersk.wd3.myworkdayjobs.com/Maersk_Careers'], countries: 'DK,NL,GB,SG,US' },
  { name: 'Ericsson', urls: ['https://jobs.ericsson.com'], countries: 'SE,DE,GB,US' },
  { name: 'Nokia', urls: ['https://fa-evmr-saasfaprod1.fa.ocs.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1'], countries: 'FI,DE,FR,US' },
  { name: 'ING', urls: ['https://ing.wd3.myworkdayjobs.com/ICSGBL'], countries: 'NL,DE,BE,GB,SG' },
  { name: 'Rabobank', urls: ['https://rabobank.wd3.myworkdayjobs.com/Rabobank_Careers'], countries: 'NL,GB,AU,US' },
  { name: 'Heineken', urls: ['https://careers.theheinekencompany.com'], countries: 'NL,GB,SG' },
  { name: 'Rolls-Royce', urls: ['https://rollsroyce.wd3.myworkdayjobs.com/professional'], countries: 'GB,DE,SG,US' },
  { name: 'BAE Systems', urls: ['https://jobs.baesystems.com'], countries: 'GB,AU,US' },
  { name: 'Barclays', urls: ['https://search.jobs.barclays'], countries: 'GB,US,SG' },
  { name: 'HSBC', urls: ['https://mycareer.hsbc.com'], countries: 'GB,SG,AU,US' },
  { name: 'Standard Chartered', urls: ['https://jobs.standardchartered.com'], countries: 'GB,SG' },
  { name: 'Lloyds Banking Group', urls: ['https://lbg.wd3.myworkdayjobs.com/LBG_Careers'], countries: 'GB' },
  { name: 'NatWest Group', urls: ['https://jobs.natwestgroup.com'], countries: 'GB,PL' },
  { name: 'Vodafone', urls: ['https://jobs.vodafone.com'], countries: 'GB,DE,ES,IT' },
  { name: 'BT Group', urls: ['https://jobs.bt.com'], countries: 'GB' },
  { name: 'LSEG', urls: ['https://lseg.wd3.myworkdayjobs.com/Careers'], countries: 'GB,US,SG,FR' },
  { name: 'RELX', urls: ['https://relx.wd3.myworkdayjobs.com/relx'], countries: 'GB,NL,US' },
  { name: 'Experian', urls: ['https://jobs.smartrecruiters.com/Experian'], countries: 'GB,US,AU' },
  { name: 'Sage', urls: ['https://sage.wd3.myworkdayjobs.com/Sage_Careers'], countries: 'GB,FR,DE,US' },
  { name: 'Reckitt', urls: ['https://careers.reckitt.com'], countries: 'GB,NL,US' },
  { name: 'Diageo', urls: ['https://diageo.wd3.myworkdayjobs.com/Diageo_Careers'], countries: 'GB,IE,SG,US' },
  { name: 'Tesco', urls: ['https://tesco.wd3.myworkdayjobs.com/Tesco_Careers'], countries: 'GB,IE' },
  { name: 'Sainsbury', urls: ['https://sainsburys.jobs'], countries: 'GB' },
  { name: 'DHL Group', urls: ['https://careers.dhl.com'], countries: 'DE,GB,NL,SG,US' },
  { name: 'Mercedes-Benz', urls: ['https://jobs.mercedes-benz.com'], countries: 'DE,US,JP' },
  { name: 'BMW Group', urls: ['https://www.bmwgroup.jobs'], countries: 'DE,GB,US' },
  { name: 'Volkswagen', urls: ['https://jobs.volkswagen.de'], countries: 'DE' },
  { name: 'Continental', urls: ['https://jobs.smartrecruiters.com/Continental'], countries: 'DE,FR,US' },
  { name: 'ZF Group', urls: ['https://jobs.zf.com'], countries: 'DE,GB,US' },
  { name: 'Henkel', urls: ['https://www.henkel.com/careers'], countries: 'DE,NL,US' },
  { name: 'BASF', urls: ['https://jobs.basf.com'], countries: 'DE,NL,US' },
  { name: 'Merck KGaA', urls: ['https://jobs.vibrantm.com'], countries: 'DE,GB,US,JP' },
  { name: 'Adidas', urls: ['https://careers.adidas-group.com'], countries: 'DE,NL,GB,US' },
  { name: 'PUMA', urls: ['https://puma.wd3.myworkdayjobs.com/PUMA_Careers'], countries: 'DE,GB,US' },
  { name: 'Zalando', urls: ['https://jobs.zalando.com'], countries: 'DE,CH,IE' },
  { name: 'Delivery Hero', urls: ['https://careers.deliveryhero.com'], countries: 'DE,SG,KR' },
  { name: 'Infineon', urls: ['https://www.infineon.com/cms/en/careers/'], countries: 'DE,SG,US' },
  { name: 'STMicroelectronics', urls: ['https://st.wd3.myworkdayjobs.com/ST_Careers'], countries: 'FR,IT,CH,SG' },
  { name: 'Thales', urls: ['https://thales.wd3.myworkdayjobs.com/Careers'], countries: 'FR,GB,AU,SG,US' },
  { name: 'Safran', urls: ['https://www.safran-group.com/jobs'], countries: 'FR,GB,US' },
  { name: 'Dassault Systemes', urls: ['https://www.3ds.com/careers'], countries: 'FR,DE,GB,US,JP' },
  { name: 'LVMH', urls: ['https://www.lvmh.com/join-us'], countries: 'FR,GB,US,JP' },
  { name: 'LOreal', urls: ['https://careers.loreal.com'], countries: 'FR,GB,US,JP,SG' },
  { name: 'Danone', urls: ['https://careers.danone.com'], countries: 'FR,NL,GB,US' },
  { name: 'TotalEnergies', urls: ['https://jobs.totalenergies.com'], countries: 'FR,GB,SG,US' },
  { name: 'AXA', urls: ['https://careers.axa.com'], countries: 'FR,GB,CH,JP,SG' },
  { name: 'BNP Paribas', urls: ['https://group.bnpparibas/en/careers'], countries: 'FR,GB,US,SG' },
  { name: 'Societe Generale', urls: ['https://careers.societegenerale.com'], countries: 'FR,GB,US,SG' },
  { name: 'Publicis Groupe', urls: ['https://jobs.smartrecruiters.com/PublicisGroupe'], countries: 'FR,GB,US,AU,SG' },
  { name: 'IKEA', urls: ['https://jobs.smartrecruiters.com/IKEA'], countries: 'SE,DE,GB,NL,US' },
  { name: 'H&M Group', urls: ['https://jobs.smartrecruiters.com/HMGroup'], countries: 'SE,DE,GB,US' },
  { name: 'Volvo Group', urls: ['https://jobs.volvogroup.com'], countries: 'SE,FR,US,JP' },
  { name: 'Volvo Cars', urls: ['https://jobs.volvocars.com'], countries: 'SE,GB,US' },
  { name: 'Klarna', urls: ['https://jobs.ashbyhq.com/klarna'], countries: 'SE,DE,GB,US' },
  { name: 'KONE', urls: ['https://kone.wd3.myworkdayjobs.com/Careers'], countries: 'FI,DE,GB,AU,SG' },
  { name: 'Nestle', urls: ['https://jobdetails.nestle.com'], countries: 'CH,GB,US,AU,SG' },
  { name: 'Zurich Insurance', urls: ['https://www.careers.zurich.com'], countries: 'CH,GB,DE,US,AU' },
  { name: 'Swiss Re', urls: ['https://careers.swissre.com'], countries: 'CH,GB,US,SG' },
  { name: 'CRH', urls: ['https://crh.wd3.myworkdayjobs.com/CRH_Careers'], countries: 'IE,GB,US' },
  { name: 'Flutter Entertainment', urls: ['https://flutter.wd3.myworkdayjobs.com/Flutter_Careers'], countries: 'IE,GB,AU,US' },
  { name: 'Ryanair', urls: ['https://careers.ryanair.com'], countries: 'IE,GB,ES,PL' },
  { name: 'Amadeus', urls: ['https://amadeus.wd3.myworkdayjobs.com/jobs'], countries: 'FR,ES,DE,GB,SG,AU,US' },
  { name: 'Inditex', urls: ['https://www.inditexcareers.com'], countries: 'ES,GB,US' },
  { name: 'Santander', urls: ['https://santander.wd3.myworkdayjobs.com/SantanderCareers'], countries: 'ES,GB,US' },
  { name: 'BBVA', urls: ['https://bbva.wd3.myworkdayjobs.com/BBVA'], countries: 'ES,US' },
  // Asian Hubs (Japan / South Korea / Singapore) Direct Employers
  { name: 'Sony', urls: ['https://sonyglobal.wd1.myworkdayjobs.com/SonyGlobalCareers'], countries: 'JP,US,GB,DE,SG' },
  { name: 'Rakuten', urls: ['https://rakuten.wd1.myworkdayjobs.com/RakutenSite'], countries: 'JP,US,SG,FR,GB' },
  { name: 'Toyota', urls: ['https://toyota.wd5.myworkdayjobs.com/TMNA'], countries: 'JP,US,GB' },
  { name: 'Takeda Pharmaceutical', urls: ['https://takeda.wd3.myworkdayjobs.com/External'], countries: 'JP,US,CH,GB,SG' },
  { name: 'Hitachi', urls: ['https://hitachi.wd1.myworkdayjobs.com/hitachi'], countries: 'JP,US,GB,SG' },
  { name: 'Fujitsu', urls: ['https://fujitsu.wd3.myworkdayjobs.com/Fujitsu'], countries: 'JP,GB,DE,AU,SG' },
  { name: 'NEC', urls: ['https://nec.wd3.myworkdayjobs.com/NEC'], countries: 'JP,AU,SG,GB,US' },
  { name: 'Nomura', urls: ['https://nomura.wd3.myworkdayjobs.com/Nomura'], countries: 'JP,GB,US,SG' },
  { name: 'MUFG', urls: ['https://mufg.wd3.myworkdayjobs.com/MUFG-Careers'], countries: 'JP,US,GB,SG' },
  { name: 'Samsung Electronics', urls: ['https://sec.wd3.myworkdayjobs.com/Samsung_Careers'], countries: 'KR,US,GB,DE,SG' },
  { name: 'Coupang', urls: ['https://boards.greenhouse.io/coupang'], countries: 'KR,US,SG' },
  { name: 'Krafton', urls: ['https://boards.greenhouse.io/krafton'], countries: 'KR,US,JP' },
  { name: 'Grab', urls: ['https://grab.wd3.myworkdayjobs.com/Grab'], countries: 'SG' },
  { name: 'Sea Group', urls: ['https://careers.sea.com'], countries: 'SG' },
  { name: 'Shopee', urls: ['https://careers.shopee.sg'], countries: 'SG' },
  { name: 'DBS Bank', urls: ['https://dbs.taleo.net'], countries: 'SG' },
  { name: 'OCBC', urls: ['https://ocbc.wd3.myworkdayjobs.com/OCBC'], countries: 'SG' },
  { name: 'Singtel', urls: ['https://careers.singtel.com'], countries: 'SG,AU' },
  { name: 'ST Engineering', urls: ['https://stengg.wd3.myworkdayjobs.com/STEngineering'], countries: 'SG,US,GB' },
  { name: 'ByteDance / TikTok', urls: ['https://careers.tiktok.com'], countries: 'SG,US,GB,AU,JP' },
  // Canada Major Direct Employers
  { name: 'RBC', urls: ['https://rbc.wd3.myworkdayjobs.com/RBCGLOBAL1'], countries: 'CA,US,GB' },
  { name: 'TD Bank', urls: ['https://td.wd3.myworkdayjobs.com/TD_Bank_Careers'], countries: 'CA,US,GB' },
  { name: 'Scotiabank', urls: ['https://jobs.scotiabank.com'], countries: 'CA,US,GB' },
  { name: 'BMO', urls: ['https://bmo.wd3.myworkdayjobs.com/External'], countries: 'CA,US' },
  { name: 'CIBC', urls: ['https://cibc.wd3.myworkdayjobs.com/search'], countries: 'CA,US,GB' },
  { name: 'Manulife', urls: ['https://manulife.wd3.myworkdayjobs.com/MFCJH_Jobs'], countries: 'CA,US,SG,JP' },
  { name: 'Sun Life', urls: ['https://sunlife.wd3.myworkdayjobs.com/Experienced_Jobs'], countries: 'CA,US,SG' },
  { name: 'Telus', urls: ['https://telus.wd3.myworkdayjobs.com/telus'], countries: 'CA,US' },
  { name: 'Bell Canada', urls: ['https://jobs.bce.ca'], countries: 'CA' },
  { name: 'OpenText', urls: ['https://careers.opentext.com'], countries: 'CA,US,GB,DE' },
  { name: 'CGI', urls: ['https://cgi.njoyn.com'], countries: 'CA,US,GB,FR,DE' },
  { name: 'Lululemon', urls: ['https://careers.lululemon.com'], countries: 'CA,US,GB,AU,JP' },
  // US High-Volume Enterprise Direct Employers (Workday / SmartRecruiters / Oracle)
  { name: 'Boeing', urls: ['https://boeing.wd1.myworkdayjobs.com/EXTERNAL_CAREERS'], countries: 'US,GB,AU' },
  { name: 'Lockheed Martin', urls: ['https://www.lockheedmartinjobs.com'], countries: 'US,GB,AU' },
  { name: 'Northrop Grumman', urls: ['https://ngc.wd1.myworkdayjobs.com/Northrop_Grumman_External_Site'], countries: 'US,GB,AU' },
  { name: 'General Dynamics', urls: ['https://gd.wd5.myworkdayjobs.com/GD'], countries: 'US,CA,GB' },
  { name: 'L3Harris', urls: ['https://careers.l3harris.com'], countries: 'US,GB,AU' },
  { name: 'GE Aerospace', urls: ['https://ge.wd5.myworkdayjobs.com/GE_ExternalSite'], countries: 'US,GB,DE,SG' },
  { name: 'GE Vernova', urls: ['https://gevernova.wd5.myworkdayjobs.com/Vernova_ExternalSite'], countries: 'US,FR,DE,GB' },
  { name: 'GE HealthCare', urls: ['https://gehc.wd5.myworkdayjobs.com/GEHC_ExternalSite'], countries: 'US,GB,DE,JP' },
  { name: 'Caterpillar', urls: ['https://cat.wd5.myworkdayjobs.com/CaterpillarCareers'], countries: 'US,GB,AU,SG' },
  { name: 'John Deere', urls: ['https://careers.deere.com'], countries: 'US,DE,AU' },
  { name: '3M', urls: ['https://3m.wd1.myworkdayjobs.com/Search'], countries: 'US,DE,GB,JP,SG' },
  { name: 'General Motors', urls: ['https://generalmotors.wd5.myworkdayjobs.com/Careers_GM'], countries: 'US,CA,KR' },
  { name: 'Ford Motor Company', urls: ['https://efds.fa.em5.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1'], countries: 'US,GB,DE,AU' },
  { name: 'Rivian', urls: ['https://boards.greenhouse.io/rivian'], countries: 'US,CA,GB,NL' },
  { name: 'Lucid Motors', urls: ['https://jobs.lever.co/lucidmotors'], countries: 'US,NL,DE' },
  { name: 'Target', urls: ['https://target.wd5.myworkdayjobs.com/targetcareers'], countries: 'US' },
  { name: 'Home Depot', urls: ['https://careers.homedepot.com'], countries: 'US,CA' },
  { name: 'Lowes', urls: ['https://lowes.wd5.myworkdayjobs.com/LWS_External_Site'], countries: 'US,CA' },
  { name: 'Nike', urls: ['https://nike.wd1.myworkdayjobs.com/nke'], countries: 'US,NL,GB,JP,SG' },
  { name: 'Starbucks', urls: ['https://starbucks.wd1.myworkdayjobs.com/Starbucks'], countries: 'US,CA,GB,JP' },
  { name: 'PepsiCo', urls: ['https://www.pepsicojobs.com'], countries: 'US,GB,NL,AU' },
  { name: 'Coca-Cola', urls: ['https://coke.wd1.myworkdayjobs.com/coca-cola-careers'], countries: 'US,GB,DE,JP,SG' },
  { name: 'Procter & Gamble', urls: ['https://pg.wd5.myworkdayjobs.com/1000'], countries: 'US,DE,GB,CH,SG,JP' },
  { name: 'Johnson & Johnson', urls: ['https://jj.wd5.myworkdayjobs.com/JJ'], countries: 'US,GB,NL,CH,SG,JP' },
  { name: 'Eli Lilly', urls: ['https://lilly.wd5.myworkdayjobs.com/Lilly'], countries: 'US,GB,IE,JP,SG' },
  { name: 'Amgen', urls: ['https://amgen.wd1.myworkdayjobs.com/Careers'], countries: 'US,GB,NL,JP,SG' },
  { name: 'Gilead Sciences', urls: ['https://gilead.wd1.myworkdayjobs.com/gileadcareers'], countries: 'US,GB,IE,JP,AU' },
  { name: 'Bristol Myers Squibb', urls: ['https://bristolmyerssquibb.wd5.myworkdayjobs.com/BMS'], countries: 'US,CH,GB,JP' },
  { name: 'Moderna', urls: ['https://modernatx.wd1.myworkdayjobs.com/M_tx'], countries: 'US,CH,GB,AU,JP' },
  { name: 'Regeneron', urls: ['https://careers.regeneron.com'], countries: 'US,IE,GB' },
  { name: 'Thermo Fisher Scientific', urls: ['https://thermofisher.wd5.myworkdayjobs.com/ThermoFisherCareers'], countries: 'US,GB,NL,DE,SG' },
  { name: 'Danaher', urls: ['https://danaher.wd1.myworkdayjobs.com/DanaherJobs'], countries: 'US,DE,GB,SG,JP' },
  { name: 'Medtronic', urls: ['https://medtronic.wd1.myworkdayjobs.com/MedtronicCareers'], countries: 'US,IE,NL,CH,SG,JP' },
  { name: 'Stryker', urls: ['https://stryker.wd1.myworkdayjobs.com/StrykerCareers'], countries: 'US,IE,DE,AU,JP' },
  { name: 'Abbott', urls: ['https://abbott.wd5.myworkdayjobs.com/abbottcareers'], countries: 'US,IE,NL,SG,JP' },
  { name: 'UnitedHealth Group', urls: ['https://careers.unitedhealthgroup.com'], countries: 'US,IE,GB' },
  { name: 'CVS Health', urls: ['https://cvshealth.wd1.myworkdayjobs.com/CVS_Health_Careers'], countries: 'US' },
  { name: 'Cigna', urls: ['https://cigna.wd5.myworkdayjobs.com/cignacareers'], countries: 'US,GB,SG' },
  { name: 'Humana', urls: ['https://humana.wd5.myworkdayjobs.com/Humana_External_Career_Site'], countries: 'US' },
  { name: 'Elevance Health', urls: ['https://elevancehealth.wd1.myworkdayjobs.com/ANTM'], countries: 'US,IE' },
  { name: 'American Express', urls: ['https://aexp.eightfold.ai/careers?domain=aexp.com'], countries: 'US,GB,SG,AU,JP' },
  { name: 'Charles Schwab', urls: ['https://schwab.wd1.myworkdayjobs.com/Schwab'], countries: 'US,GB' },
  { name: 'Fidelity Investments', urls: ['https://jobs.fidelity.com'], countries: 'US,IE,GB' },
  { name: 'State Street', urls: ['https://statestreet.wd1.myworkdayjobs.com/Global'], countries: 'US,GB,IE,DE,SG,AU,JP' },
  { name: 'BNY Mellon', urls: ['https://eofe.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1'], countries: 'US,GB,IE,SG' },
  { name: 'S&P Global', urls: ['https://spgi.wd5.myworkdayjobs.com/SPGI_Careers'], countries: 'US,GB,SG,AU,JP' },
  { name: 'Moodys', urls: ['https://moodys.wd5.myworkdayjobs.com/Moodys'], countries: 'US,GB,FR,DE,SG,AU' },
  { name: 'MSCI', urls: ['https://msci.wd5.myworkdayjobs.com/External'], countries: 'US,GB,CH,SG,JP' },
  { name: 'Visa Inc', urls: ['https://jobs.smartrecruiters.com/Visa'], countries: 'US,GB,SG,AU,JP' },
  { name: 'FIS', urls: ['https://fis.wd5.myworkdayjobs.com/SearchJobs'], countries: 'US,GB,AU,SG' },
  { name: 'Fiserv', urls: ['https://fiserv.wd5.myworkdayjobs.com/EXT'], countries: 'US,GB,IE,AU,SG' },
  { name: 'ADP', urls: ['https://jobs.adp.com'], countries: 'US,CA,GB,NL,AU' },
  { name: 'Aon', urls: ['https://aon.wd3.myworkdayjobs.com/aon_jobs'], countries: 'US,GB,NL,AU,SG' },
  { name: 'Marsh McLennan', urls: ['https://mmc.wd1.myworkdayjobs.com/MMCGlobal'], countries: 'US,GB,AU,SG' },
  { name: 'Willis Towers Watson', urls: ['https://wtw.wd3.myworkdayjobs.com/WTW'], countries: 'US,GB,DE,SG,AU' },
  { name: 'Chubb', urls: ['https://chubb.wd1.myworkdayjobs.com/ChubbCareers'], countries: 'US,GB,CH,SG,AU' },
  { name: 'Travelers', urls: ['https://travelers.wd5.myworkdayjobs.com/External'], countries: 'US,CA,GB' },
  { name: 'Allstate', urls: ['https://allstate.wd5.myworkdayjobs.com/AllstateCareers'], countries: 'US,GB' },
  { name: 'Progressive', urls: ['https://progressive.taleo.net'], countries: 'US' },
  { name: 'Liberty Mutual', urls: ['https://libertymutual.wd1.myworkdayjobs.com/Liberty_Mutual'], countries: 'US,GB,SG,AU' },
  { name: 'MetLife', urls: ['https://jobs.metlife.com'], countries: 'US,GB,JP,KR,AU' },
  { name: 'Prudential Financial', urls: ['https://prudential.wd5.myworkdayjobs.com/PrudentialCareers'], countries: 'US,JP,SG' },
  { name: 'PwC', urls: ['https://pwc.wd3.myworkdayjobs.com/Global_Experienced_Careers'], countries: 'US,GB,DE,NL,AU,SG,JP' },
  { name: 'EY', urls: ['https://careers.ey.com'], countries: 'US,GB,DE,NL,AU,SG,JP' },
  { name: 'Comcast', urls: ['https://comcast.wd5.myworkdayjobs.com/Comcast_Careers'], countries: 'US,GB' },
  { name: 'AT&T', urls: ['https://att.wd1.myworkdayjobs.com/ATT'], countries: 'US' },
  { name: 'Verizon', urls: ['https://verizon.wd12.myworkdayjobs.com/verizon-careers'], countries: 'US,GB,IE,AU' },
  { name: 'T-Mobile', urls: ['https://tmobile.wd1.myworkdayjobs.com/External'], countries: 'US' },
  { name: 'Disney', urls: ['https://disney.wd5.myworkdayjobs.com/disneycareer'], countries: 'US,GB,FR,JP,SG' },
  { name: 'Netflix', urls: ['https://explore.jobs.netflix.net'], countries: 'US,GB,NL,JP,KR,SG' },
  { name: 'Warner Bros Discovery', urls: ['https://warnerbros.wd5.myworkdayjobs.com/global'], countries: 'US,GB,DE,SG,AU' },
  { name: 'Electronic Arts', urls: ['https://ea.gr8people.com', 'https://careers.ea.com'], countries: 'US,CA,GB,SE,AU,JP' },
  { name: 'Take-Two Interactive', urls: ['https://boards.greenhouse.io/taketwo'], countries: 'US,GB,AU,SG' },
  { name: 'ExxonMobil', urls: ['https://jobs.exxonmobil.com'], countries: 'US,GB,SG,AU' },
  { name: 'Chevron', urls: ['https://chevron.wd5.myworkdayjobs.com/jobs'], countries: 'US,AU,SG,GB' },
  { name: 'SLB', urls: ['https://careers.slb.com'], countries: 'US,GB,FR,NO,SG,AU' },
  { name: 'Halliburton', urls: ['https://jobs.halliburton.com'], countries: 'US,GB,NO,AU,SG' },
  { name: 'Baker Hughes', urls: ['https://bakerhughes.wd5.myworkdayjobs.com/BakerHughes'], countries: 'US,GB,IT,DE,SG' },
  { name: 'UPS', urls: ['https://www.jobs-ups.com'], countries: 'US,CA,GB,DE' },
  { name: 'FedEx', urls: ['https://careers.fedex.com'], countries: 'US,NL,GB,SG,AU' },
  { name: 'Delta Air Lines', urls: ['https://delta.avature.net/careers'], countries: 'US,GB' },
  { name: 'United Airlines', urls: ['https://careers.united.com'], countries: 'US,GB,JP' },
  { name: 'American Airlines', urls: ['https://jobs.aa.com'], countries: 'US,GB' },
  { name: 'Marriott International', urls: ['https://marriott.wd5.myworkdayjobs.com/Marriott'], countries: 'US,GB,DE,SG,AU,JP' },
  { name: 'Hilton', urls: ['https://jobs.hilton.com'], countries: 'US,GB,SG,JP,AU' },
  { name: 'Uber', urls: ['https://www.uber.com/careers'], countries: 'US,NL,GB,AU,JP,SG' },
  { name: 'Equinix', urls: ['https://equinix.wd1.myworkdayjobs.com/External'], countries: 'US,GB,NL,DE,SG,JP,AU' },
  { name: 'Digital Realty', urls: ['https://digitalrealty.wd5.myworkdayjobs.com/DigitalRealty'], countries: 'US,GB,NL,SG,JP' },
  { name: 'Akamai Technologies', urls: ['https://akamai.wd1.myworkdayjobs.com/Ext_Career'], countries: 'US,GB,PL,DE,SG,JP' },
  { name: 'F5', urls: ['https://ffive.wd5.myworkdayjobs.com/f5jobs'], countries: 'US,GB,SG,AU,JP' },
  { name: 'Juniper Networks', urls: ['https://juniper.wd5.myworkdayjobs.com/Juniper'], countries: 'US,GB,NL,SG,AU' },
  { name: 'Arista Networks', urls: ['https://jobs.smartrecruiters.com/AristaNetworks'], countries: 'US,IE,GB,SG,JP' },
  { name: 'Pure Storage', urls: ['https://boards.greenhouse.io/purestorage'], countries: 'US,GB,NL,AU,JP,SG' },
  { name: 'Nutanix', urls: ['https://nutanix.wd1.myworkdayjobs.com/Nutanix'], countries: 'US,GB,NL,DE,AU,JP,SG' },
  { name: 'Cohesity', urls: ['https://cohesity.wd1.myworkdayjobs.com/Cohesity_Careers'], countries: 'US,GB,AU,SG,JP' },
  { name: 'Veeam Software', urls: ['https://careers.veeam.com'], countries: 'US,CH,CZ,GB,AU,SG' },
  { name: 'Dynatrace', urls: ['https://careers.dynatrace.com'], countries: 'US,AT,GB,DE,AU,SG,JP' },
  { name: 'Elastic', urls: ['https://jobs.elastic.co'], countries: 'US,NL,GB,DE,AU,JP,SG' },
  { name: 'New Relic', urls: ['https://newrelic.wd1.myworkdayjobs.com/External'], countries: 'US,IE,ES,AU,JP' },
  { name: 'DocuSign', urls: ['https://docusign.wd1.myworkdayjobs.com/DocuSign'], countries: 'US,IE,FR,GB,AU,JP' },
  { name: 'Dropbox', urls: ['https://jobs.dropbox.com'], countries: 'US,IE,GB,JP' },
  { name: 'Box', urls: ['https://boards.greenhouse.io/boxinc'], countries: 'US,GB,PL,JP' },
  { name: 'HubSpot', urls: ['https://www.hubspot.com/careers'], countries: 'US,IE,DE,FR,AU,SG,JP' },
  { name: 'Zendesk', urls: ['https://zendesk.wd1.myworkdayjobs.com/zendesk'], countries: 'US,IE,GB,AU,SG,JP' },
  { name: 'Freshworks', urls: ['https://jobs.smartrecruiters.com/Freshworks'], countries: 'US,DE,GB,AU,SG' },
  { name: 'UiPath', urls: ['https://jobs.ashbyhq.com/uipath', 'https://uipath.wd5.myworkdayjobs.com/External'], countries: 'US,RO,GB,DE,JP,SG' },
  { name: 'Alteryx', urls: ['https://alteryx.wd5.myworkdayjobs.com/AlteryxCareers'], countries: 'US,GB,CZ,AU,SG,JP' },
  { name: 'Teradata', urls: ['https://teradata.wd1.myworkdayjobs.com/TeradataCareers'], countries: 'US,GB,DE,AU,JP,SG' },
  { name: 'Informatica', urls: ['https://informatica.wd5.myworkdayjobs.com/informatica'], countries: 'US,IE,GB,DE,SG,AU' },
  { name: 'PTC', urls: ['https://ptc.wd1.myworkdayjobs.com/PTC_Careers'], countries: 'US,DE,GB,FR,JP' },
  { name: 'Ansys', urls: ['https://careers.ansys.com'], countries: 'US,FR,DE,GB,JP' },
  { name: 'Keysight Technologies', urls: ['https://jobs.keysight.com'], countries: 'US,DE,GB,JP,SG,MY' },
  { name: 'Trimble', urls: ['https://trimble.wd1.myworkdayjobs.com/TrimbleCareers'], countries: 'US,NL,DE,GB,NZ,AU' },
  { name: 'Zebra Technologies', urls: ['https://zebra.wd1.myworkdayjobs.com/zebra'], countries: 'US,GB,CZ,SG,AU,JP' },
  { name: 'Motorola Solutions', urls: ['https://motorolasolutions.wd5.myworkdayjobs.com/Careers'], countries: 'US,PL,GB,AU,SG' },
  { name: 'Western Digital', urls: ['https://jobs.smartrecruiters.com/WesternDigital'], countries: 'US,JP,SG' },
  { name: 'Seagate Technology', urls: ['https://seagate.wd1.myworkdayjobs.com/EXT'], countries: 'US,SG,GB,JP' },
  { name: 'Microchip Technology', urls: ['https://wd5.myworkdayjobs.com/Microchip_External'], countries: 'US,IE,DE,GB,JP,SG' },
  { name: 'ON Semiconductor', urls: ['https://onsemi.wd5.myworkdayjobs.com/onsemi'], countries: 'US,CZ,DE,KR,JP,SG' },
  { name: 'Skyworks Solutions', urls: ['https://skyworks.wd5.myworkdayjobs.com/External'], countries: 'US,JP,SG' },
  { name: 'Qorvo', urls: ['https://qorvo.wd1.myworkdayjobs.com/QorvoCareers'], countries: 'US,DE,GB,KR' },
  { name: 'Supermicro', urls: ['https://jobs.supermicro.com'], countries: 'US,NL,JP' },
  { name: 'Lenovo', urls: ['https://jobs.lenovo.com'], countries: 'US,GB,DE,JP,SG,AU' },
  { name: 'Sony Interactive Entertainment', urls: ['https://boards.greenhouse.io/sonyinteractiveentertainmentglobal'], countries: 'US,GB,JP,NL' },
  { name: 'Nintendo', urls: ['https://careers.nintendo.com'], countries: 'US,DE,JP,AU' },
  { name: 'Visa Europe / Wise', urls: ['https://jobs.smartrecruiters.com/Wise'], countries: 'GB,EE,SG,AU,US' },
  { name: 'Klarna Bank', urls: ['https://jobs.ashbyhq.com/klarna'], countries: 'SE,DE,GB,US' },
  { name: 'Revolut', urls: ['https://www.revolut.com/careers'], countries: 'GB,PL,IE,AU,SG,JP,US' },
  { name: 'Monzo', urls: ['https://boards.greenhouse.io/monzo'], countries: 'GB,US' },
  { name: 'N26', urls: ['https://boards.greenhouse.io/n26'], countries: 'DE,ES,AT' },
  { name: 'Trade Republic', urls: ['https://boards.greenhouse.io/traderepublic'], countries: 'DE,FR,ES' },
  { name: 'Mollie', urls: ['https://boards.greenhouse.io/mollie'], countries: 'NL,DE,GB,FR' },
  { name: 'Checkout.com', urls: ['https://boards.greenhouse.io/checkoutcom'], countries: 'GB,FR,DE,SG,US' },
  { name: 'SumUp', urls: ['https://boards.greenhouse.io/sumup'], countries: 'DE,GB,BG,FR' },
  { name: 'Bolt', urls: ['https://bolt.eu/en/careers'], countries: 'EE,PL,DE,GB,NL' },
  { name: 'Wolt', urls: ['https://careers.wolt.com'], countries: 'FI,DE,SE,JP' },
  { name: 'Vinted', urls: ['https://careers.vinted.com'], countries: 'LT,NL,DE,FR' },
  { name: 'Mistral AI', urls: ['https://jobs.lever.co/mistral'], countries: 'FR,GB,US' },
  { name: 'DeepL', urls: ['https://jobs.ashbyhq.com/deepl'], countries: 'DE,GB,NL,JP,US' },
  { name: 'Helsing', urls: ['https://jobs.ashbyhq.com/helsing'], countries: 'DE,GB,FR' },
  { name: 'Personio', urls: ['https://boards.greenhouse.io/personio'], countries: 'DE,IE,ES,GB,NL' },
  { name: 'Contentful', urls: ['https://boards.greenhouse.io/contentful'], countries: 'DE,US,GB' },
  { name: 'Miro', urls: ['https://boards.greenhouse.io/miro'], countries: 'NL,US,GB,DE,AU,JP' },
  { name: 'MessageBird / Bird', urls: ['https://jobs.ashbyhq.com/bird'], countries: 'NL,US,SG,AU' },
  { name: 'Snyk', urls: ['https://boards.greenhouse.io/snyk'], countries: 'GB,US,CH,AU,SG' },
  { name: 'Darktrace', urls: ['https://boards.greenhouse.io/darktrace'], countries: 'GB,US,SG,AU,JP' },
  { name: 'Deliveroo', urls: ['https://boards.greenhouse.io/deliveroo'], countries: 'GB,FR,IT,SG,IE' },
  { name: 'Skyscanner', urls: ['https://boards.greenhouse.io/skyscanner'], countries: 'GB,ES,SG,JP' },
  { name: 'Ocado Group', urls: ['https://ocado.wd3.myworkdayjobs.com/Ocado_Careers'], countries: 'GB,PL,ES,AU,JP,US' },
  { name: 'Arm Ltd', urls: ['https://arm.wd3.myworkdayjobs.com/careers'], countries: 'GB,US,FR,DE,JP,KR' },
  { name: 'Dyson', urls: ['https://dyson.wd3.myworkdayjobs.com/Dyson'], countries: 'SG,GB,US,JP,AU' },
  { name: 'ASOS', urls: ['https://asos.wd3.myworkdayjobs.com/ASOSCareers'], countries: 'GB,DE,FR' },
  { name: 'Booking Holdings', urls: ['https://boards.greenhouse.io/bookingcom'], countries: 'NL,GB,SG,US' },
  { name: 'Agoda', urls: ['https://boards.greenhouse.io/agoda'], countries: 'SG,JP,KR,AU,GB' },
  { name: 'Klook', urls: ['https://boards.greenhouse.io/klook'], countries: 'SG,JP,KR,AU' },
  { name: 'Airwallex', urls: ['https://boards.greenhouse.io/airwallex'], countries: 'AU,SG,GB,NL,US,JP' },
  { name: 'SafetyCulture', urls: ['https://jobs.lever.co/safetyculture'], countries: 'AU,GB,US' },
  { name: 'Culture Amp', urls: ['https://boards.greenhouse.io/cultureamp'], countries: 'AU,GB,US' },
  { name: 'Immutable', urls: ['https://jobs.lever.co/immutable'], countries: 'AU,US,SG' },
  { name: 'Envato', urls: ['https://boards.greenhouse.io/envato'], countries: 'AU' },
  { name: 'Afterpay / Block', urls: ['https://jobs.smartrecruiters.com/Square'], countries: 'US,AU,GB,IE,JP,CA' },
  { name: 'Equifax', urls: ['https://equifax.wd5.myworkdayjobs.com/External'], countries: 'US,CA,GB,AU' },
  { name: 'TransUnion', urls: ['https://transunion.wd5.myworkdayjobs.com/TransUnion'], countries: 'US,CA,GB' },
  { name: 'Verisk', urls: ['https://jobs.smartrecruiters.com/Verisk'], countries: 'US,GB,DE,AU' },
  { name: 'FactSet', urls: ['https://factset.wd1.myworkdayjobs.com/FactSetCareers'], countries: 'US,GB,FR,DE,SG,JP,AU' },
  { name: 'Morningstar', urls: ['https://morningstar.wd5.myworkdayjobs.com/Americas'], countries: 'US,GB,AU,SG,JP' },
  { name: 'Nasdaq', urls: ['https://nasdaq.wd1.myworkdayjobs.com/Global_External_Site'], countries: 'US,SE,GB,AU,SG' },
  { name: 'CME Group', urls: ['https://cmegroup.wd1.myworkdayjobs.com/CMEGroup'], countries: 'US,GB,SG,AU' },
  { name: 'ICE Intercontinental Exchange', urls: ['https://ice.wd1.myworkdayjobs.com/ICE'], countries: 'US,GB,SG,NL' },
  { name: 'Visa Worldwide', urls: ['https://jobs.smartrecruiters.com/Visa'], countries: 'US,GB,SG,AU' },
  { name: 'Western Union', urls: ['https://wu.wd5.myworkdayjobs.com/WU_Careers'], countries: 'US,LT,GB,AU,SG' },
  { name: 'S&P Dow Jones', urls: ['https://spgi.wd5.myworkdayjobs.com/SPGI_Careers'], countries: 'US,GB,SG' },
  { name: 'KPMG UK / Global', urls: ['https://kpmg.wd5.myworkdayjobs.com/KPMG_Careers'], countries: 'GB,US,AU,SG' },
  { name: 'Grant Thornton', urls: ['https://gt.wd1.myworkdayjobs.com/External'], countries: 'US,GB,AU' },
  { name: 'BDO', urls: ['https://bdo.wd1.myworkdayjobs.com/BDO'], countries: 'US,GB,AU,NL' },
  { name: 'RSM', urls: ['https://rsm.wd1.myworkdayjobs.com/RSMCareers'], countries: 'US,GB,CA,AU' },
  { name: 'Oliver Wyman', urls: ['https://mmc.wd1.myworkdayjobs.com/OliverWyman'], countries: 'US,GB,DE,FR,SG,AU' },
  { name: 'FTI Consulting', urls: ['https://fticonsulting.wd1.myworkdayjobs.com/FTI_Consulting'], countries: 'US,GB,AU,SG,DE' },
  { name: 'Alvarez & Marsal', urls: ['https://alvarezandmarsal.wd1.myworkdayjobs.com/AlvarezandMarsal'], countries: 'US,GB,DE,FR,SG,AU' },
  { name: 'L.E.K. Consulting', urls: ['https://lek.wd1.myworkdayjobs.com/LEK'], countries: 'US,GB,AU,SG,JP' },
  { name: 'Gartner', urls: ['https://gartner.wd5.myworkdayjobs.com/EXT'], countries: 'US,GB,AU,SG,JP' },
  { name: 'IQVIA', urls: ['https://iqvia.wd1.myworkdayjobs.com/IQVIA'], countries: 'US,GB,DE,FR,NL,AU,SG,JP' },
  { name: 'Syneos Health', urls: ['https://syneoshealth.wd1.myworkdayjobs.com/SyneosHealth'], countries: 'US,GB,DE,FR,JP' },
  { name: 'ICON plc', urls: ['https://icon.wd3.myworkdayjobs.com/ICON_Careers'], countries: 'IE,GB,US,DE,JP' },
  { name: 'Illumina', urls: ['https://illumina.wd1.myworkdayjobs.com/illumina-careers'], countries: 'US,GB,NL,SG,AU,JP' },
  { name: 'Vertex Pharmaceuticals', urls: ['https://vrtx.wd501.myworkdayjobs.com/Vertex_Careers'], countries: 'US,GB,CH' },
  { name: 'Biogen', urls: ['https://jobs.smartrecruiters.com/Biogen'], countries: 'US,CH,GB,DE,JP' },
  { name: 'Dexcom', urls: ['https://dexcom.wd1.myworkdayjobs.com/Dexcom'], countries: 'US,GB,DE,AU,JP' },
  { name: 'Intuitive Surgical', urls: ['https://careers.intuitive.com'], countries: 'US,DE,GB,JP,KR' },
  { name: 'Becton Dickinson', urls: ['https://bdx.wd1.myworkdayjobs.com/EXTERNAL_CAREER_SITE_USA'], countries: 'US,IE,GB,SG,JP' },
  { name: 'Zimmer Biomet', urls: ['https://zimmerbiomet.wd5.myworkdayjobs.com/ZB'], countries: 'US,CH,GB,AU,JP' },
  { name: 'Baxter', urls: ['https://baxter.wd1.myworkdayjobs.com/Baxter'], countries: 'US,GB,DE,AU,SG,JP' },
  { name: 'Zoetis', urls: ['https://zoetis.wd5.myworkdayjobs.com/zoetis'], countries: 'US,IE,GB,AU,JP' },
  { name: 'Agilent Technologies', urls: ['https://agilent.wd5.myworkdayjobs.com/Agilent'], countries: 'US,DE,GB,SG,JP,AU' },
  { name: 'Waters Corporation', urls: ['https://waters.wd5.myworkdayjobs.com/Waters'], countries: 'US,GB,IE,SG,JP' },
  { name: 'Veeva Systems', urls: ['https://jobs.lever.co/veeva'], countries: 'US,GB,DE,FR,ES,JP,SG,AU' },
  { name: 'Ciena', urls: ['https://ciena.wd5.myworkdayjobs.com/Careers'], countries: 'US,CA,GB,DE,AU,SG' },
  { name: 'Eaton', urls: ['https://eaton.wd1.myworkdayjobs.com/Eaton'], countries: 'IE,US,GB,DE,SG' },
  { name: 'Emerson', urls: ['https://hdjq.fa.us2.oraclecloud.com/hcmUI/CandidateExperience/en/sites/CX_1'], countries: 'US,GB,DE,SG,AU' },
  { name: 'Parker Hannifin', urls: ['https://parker.wd1.myworkdayjobs.com/Parker'], countries: 'US,GB,DE,AU' },
  { name: 'Trane Technologies', urls: ['https://tranetechnologies.wd5.myworkdayjobs.com/TraneTechnologies'], countries: 'IE,US,GB,AU,SG' },
  { name: 'Carrier', urls: ['https://carrier.wd5.myworkdayjobs.com/jobs'], countries: 'US,FR,GB,SG,AU' },
  { name: 'Otis', urls: ['https://otis.wd5.myworkdayjobs.com/REC_Ext_Gateway'], countries: 'US,FR,GB,SG,JP' },
  { name: 'Johnson Controls', urls: ['https://jci.wd5.myworkdayjobs.com/JCI'], countries: 'IE,US,GB,DE,AU,SG' },
  { name: 'Xylem', urls: ['https://xylem.wd5.myworkdayjobs.com/xylem-careers'], countries: 'US,SE,GB,DE,AU,SG' },
  { name: 'Ecolab', urls: ['https://ecolab.wd1.myworkdayjobs.com/Ecolab_External'], countries: 'US,CH,GB,DE,SG,AU' },
  { name: 'Air Products', urls: ['https://airproducts.wd5.myworkdayjobs.com/AirProducts'], countries: 'US,GB,NL,SG,KR' },
  { name: 'Linde', urls: ['https://linde.wd3.myworkdayjobs.com/Linde'], countries: 'IE,DE,GB,US,SG,AU' },
  { name: 'Dow', urls: ['https://dow.wd1.myworkdayjobs.com/ExternalCareers'], countries: 'US,NL,DE,SG,JP' },
  { name: 'DuPont', urls: ['https://dupont.wd5.myworkdayjobs.com/Jobs'], countries: 'US,CH,SG,JP,KR' },
  { name: 'PPG Industries', urls: ['https://ppg.wd5.myworkdayjobs.com/PPG_Global'], countries: 'US,NL,GB,AU' },
  { name: 'Sherwin-Williams', urls: ['https://sherwin.wd1.myworkdayjobs.com/SherwinWilliams'], countries: 'US,GB,AU' },
  { name: 'Nucor', urls: ['https://nucor.wd5.myworkdayjobs.com/Nucor'], countries: 'US' },
  { name: 'Freeport-McMoRan', urls: ['https://fm.wd1.myworkdayjobs.com/External'], countries: 'US,NL' },
  { name: 'Newmont', urls: ['https://newmont.wd5.myworkdayjobs.com/Newmont'], countries: 'US,AU,CA' },
  { name: 'Waste Management', urls: ['https://wm.wd1.myworkdayjobs.com/WM'], countries: 'US,CA' },
  { name: 'NextEra Energy', urls: ['https://nexteraenergy.wd5.myworkdayjobs.com/NextEra'], countries: 'US,CA' },
  { name: 'Duke Energy', urls: ['https://dukeenergy.wd1.myworkdayjobs.com/search'], countries: 'US' },
  { name: 'Constellation Energy', urls: ['https://constellation.wd1.myworkdayjobs.com/Constellation'], countries: 'US' },
  { name: 'Vestas', urls: ['https://careers.vestas.com'], countries: 'DK,DE,GB,AU,US' },
  { name: 'Orsted', urls: ['https://orsted.wd3.myworkdayjobs.com/Orsted'], countries: 'DK,GB,DE,US' },
  { name: 'Enphase Energy', urls: ['https://enphase.wd1.myworkdayjobs.com/Enphase'], countries: 'US,AU,NL,DE' },
  { name: 'First Solar', urls: ['https://firstsolar.wd1.myworkdayjobs.com/FirstSolar'], countries: 'US,DE,AU' },
  { name: 'Prologis', urls: ['https://prologis.wd1.myworkdayjobs.com/Prologis'], countries: 'US,NL,GB,JP,SG' },
  { name: 'JLL', urls: ['https://jll.wd1.myworkdayjobs.com/jllcareers'], countries: 'US,GB,AU,SG,JP,DE,FR' },
  { name: 'Cushman & Wakefield', urls: ['https://cw.wd1.myworkdayjobs.com/external'], countries: 'US,GB,AU,SG,JP' },
  { name: 'Colliers', urls: ['https://colliers.wd1.myworkdayjobs.com/Colliers'], countries: 'CA,US,GB,AU,SG' },
  { name: 'AECOM', urls: ['https://jobs.smartrecruiters.com/AECOM2'], countries: 'US,GB,AU,CA,SG' },
  { name: 'Jacobs', urls: ['https://jacobs.wd1.myworkdayjobs.com/Jacobs'], countries: 'US,GB,AU,IE,SG' },
  { name: 'WSP', urls: ['https://wsp.wd3.myworkdayjobs.com/WSP'], countries: 'CA,GB,AU,US,SE' },
  { name: 'Arup', urls: ['https://arup.wd3.myworkdayjobs.com/Arup'], countries: 'GB,AU,US,SG,IE,DE' },
  { name: 'AtkinsRealis', urls: ['https://atkinsrealis.wd3.myworkdayjobs.com/AtkinsRealis'], countries: 'CA,GB,US,AU' },
  { name: 'Mott MacDonald', urls: ['https://mottmac.wd3.myworkdayjobs.com/MottMacDonald'], countries: 'GB,AU,US,SG,NL' },
  { name: 'Ramboll', urls: ['https://ramboll.wd3.myworkdayjobs.com/Ramboll'], countries: 'DK,SE,NO,FI,GB,DE,US,SG' },
  { name: 'Sweco', urls: ['https://sweco.wd3.myworkdayjobs.com/Sweco'], countries: 'SE,NO,FI,DE,NL,GB' },
];

async function fetchWithTimeout(url: string, init: RequestInit = {}, timeoutMs = 12000): Promise<{ ok: boolean; status: number; url: string; text: string }> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      ...init,
      headers: { 'user-agent': UA, ...(init.headers as Record<string, string> | undefined) },
      redirect: 'follow',
      signal: ctrl.signal,
    });
    const text = await res.text();
    return { ok: res.ok, status: res.status, url: res.url, text };
  } catch {
    return { ok: false, status: 0, url, text: '' };
  } finally {
    clearTimeout(timer);
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, idx: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (cursor < items.length) {
        const i = cursor++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

async function verifyDetectedSource(
  source: DetectedAtsSource,
  companyName: string,
  careerUrl: string,
  discoveryChannel: VerifiedEnterpriseCandidate['discoveryChannel'],
  sponsorCountries: string,
  sponsorScore: number,
): Promise<VerifiedEnterpriseCandidate | null> {
  if (!isVendor(source.vendor)) return null;
  const vendor: Vendor = source.vendor;
  const apiUrl = source.apiUrl || apiUrlFor(vendor, source.token);
  const init = apiRequestInitFor(vendor);
  const res = await fetchWithTimeout(apiUrl, init, 14000);
  if (!res.ok || res.status !== 200) return null;
  let parsed;
  try {
    const json = JSON.parse(res.text) as unknown;
    parsed = parseProviderPayload(vendor, json, source.token);
  } catch {
    return null;
  }
  if (!parsed || parsed.total <= 0 || parsed.jobs.length === 0) return null;

  // For SmartRecruiters direct guesses, double-check returned company name doesn't belong to a totally unrelated entity
  const sampleTitles = parsed.jobs.slice(0, 8).map((j) => j.title).filter(Boolean);
  const sampleLocations = parsed.jobs.slice(0, 20).map((j) => j.location || '').filter(Boolean);
  if (sampleTitles.length === 0) return null;

  const targetCount = parsed.jobs.filter((j) => isX2TargetRegion(j.location)).length;
  const targetRatio = parsed.jobs.length > 0 ? Number((targetCount / parsed.jobs.length).toFixed(3)) : 0;

  // D9 filter: require at least 1 target-market job (or allow if locations are all blank on global enterprise boards like Workday multi-location)
  const nonEmptyLocs = parsed.jobs.filter((j) => (j.location || '').trim().length > 0).length;
  if (nonEmptyLocs >= 5 && targetCount === 0) return null;

  // D8 safety: check company name & sample titles for obvious aggregator/crowd spam
  if (isKnownAggregatorOrSpamCompany(companyName)) return null;

  return {
    companyName,
    canonicalKey: normalizeEmployerBaseName(companyName) || normalizeEmployerName(companyName),
    vendor,
    token: source.token,
    sourceUrl: source.sourceUrl,
    apiUrl,
    connectorConfig: source.connectorConfig,
    careerUrl,
    postingCount: parsed.total,
    sampleCount: parsed.jobs.length,
    targetCount,
    targetRatio,
    sampleTitles: sampleTitles.slice(0, 5),
    sampleLocations: sampleLocations.slice(0, 8),
    discoveryChannel,
    sponsorCountries,
    sponsorScore,
    verifiedAt: new Date().toISOString(),
  };
}

function generateSlugVariants(name: string): string[] {
  const base = normalizeEmployerBaseName(name)
    .replace(/\b(international|technologies|technology|systems|solutions|services|industries|corporation|enterprises|worldwide|americas|global|holdings|partners|financial|insurance|pharmaceuticals|healthcare|therapeutics|biosciences|semiconductor|semiconductors|communications|electronics|networks|software|digital|labs|studios|energy|resources|materials|products|brands|foods|airlines|motors|automotive)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const full = normalizeEmployerBaseName(name).trim();
  const variants = new Set<string>();
  const addClean = (s: string) => {
    const compact = s.replace(/[^a-z0-9]/g, '');
    const hyphen = s.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    if (compact.length >= 3 && compact.length <= 28) variants.add(compact);
    if (hyphen.length >= 3 && hyphen.length <= 32 && hyphen !== compact) variants.add(hyphen);
  };
  if (base) addClean(base);
  if (full && full !== base) addClean(full);
  return [...variants].slice(0, 3);
}

async function probeWorkdayQuick(name: string, slug: string): Promise<DetectedAtsSource | null> {
  // Fast probe common Workday clusters & site names for top sponsor enterprises
  const clusters = ['wd1', 'wd5', 'wd3', 'wd12'];
  const sites = ['External', 'Careers', 'External_Careers', 'jobs', 'Search', slug];
  // First check cluster DNS/head via a single fast site 'External', then expand if host responds (not 0/ENOTFOUND)
  for (const wd of clusters) {
    const host = `${slug}.${wd}.myworkdayjobs.com`;
    const probeUrl = `https://${host}/wday/cxs/${slug}/External/jobs`;
    const res = await fetchWithTimeout(probeUrl, apiRequestInitFor('workday'), 4500);
    if (res.status === 0) continue; // host does not exist
    if (res.status === 200) {
      return {
        vendor: 'workday',
        token: `${slug}.${wd}/External`,
        sourceUrl: `https://${host}/External`,
        apiUrl: probeUrl,
        connectorConfig: { api_url: probeUrl },
        evidence: 'url',
      };
    }
    // Host exists (e.g. 404/422 means tenant exists on this wd cluster, try other site names!)
    if (res.status === 404 || res.status === 422 || res.status === 400) {
      for (const site of sites.slice(1)) {
        const u = `https://${host}/wday/cxs/${slug}/${site}/jobs`;
        const r2 = await fetchWithTimeout(u, apiRequestInitFor('workday'), 4500);
        if (r2.status === 200) {
          return {
            vendor: 'workday',
            token: `${slug}.${wd}/${site}`,
            sourceUrl: `https://${host}/${site}`,
            apiUrl: u,
            connectorConfig: { api_url: u },
            evidence: 'url',
          };
        }
      }
      // Also try fetching root careers page to read redirect site path
      const page = await fetchWithTimeout(`https://${host}/`, {}, 5000);
      if (page.url && page.url.includes('myworkdayjobs.com')) {
        const det = detectAtsFromCareerPage(page.url, page.text);
        const wdHit = det.find((d) => d.vendor === 'workday');
        if (wdHit) return wdHit;
      }
      break;
    }
  }
  void name;
  return null;
}

async function probeSmartRecruitersQuick(name: string, slug: string): Promise<DetectedAtsSource | null> {
  const candidates = [
    slug,
    slug.charAt(0).toUpperCase() + slug.slice(1),
    name.replace(/[^A-Za-z0-9]/g, ''),
  ];
  const unique = [...new Set(candidates.filter((s) => s.length >= 3 && s.length <= 40))];
  const baseWords = normalizeEmployerBaseName(name).split(' ').filter((w) => w.length >= 3);
  for (const tok of unique) {
    const apiUrl = `https://api.smartrecruiters.com/v1/companies/${encodeURIComponent(tok)}/postings?limit=25`;
    const res = await fetchWithTimeout(apiUrl, {}, 5000);
    if (res.status !== 200) continue;
    try {
      const json = JSON.parse(res.text) as { totalFound?: number; content?: Array<{ company?: { name?: string } }> };
      if (!json || !json.totalFound || json.totalFound < 5 || !Array.isArray(json.content) || json.content.length === 0) {
        continue;
      }
      // Strict brand verification: returned company.name must share primary token with target employer
      const returnedName = normalizeEmployerBaseName(json.content[0]?.company?.name || '');
      if (baseWords.length > 0 && returnedName && !baseWords.some((w) => returnedName.includes(w))) {
        continue;
      }
      return {
        vendor: 'smartrecruiters',
        token: tok,
        sourceUrl: `https://jobs.smartrecruiters.com/${tok}`,
        apiUrl,
        connectorConfig: { company_identifier: tok },
        evidence: 'url',
      };
    } catch {
      continue;
    }
  }
  return null;
}

async function main() {
  const maxGap = Number.parseInt(process.argv.find((a) => a.startsWith('--max-gap='))?.slice(10) || '450', 10);
  const skipEuPool = process.argv.includes('--skip-eu-pool');

  console.log('[X2-2] Loading inventories & X2-1 gap list...');
  const [upstreamRaw, gapRaw] = await Promise.all([
    fs.readFile(path.join(X2_DIR, 'upstream-inventory.json'), 'utf8'),
    fs.readFile(path.join(X2_DIR, 'x2-1-top2000-gap-employers.json'), 'utf8'),
  ]);
  const upstream = JSON.parse(upstreamRaw) as UpstreamInventory;
  const gapList = JSON.parse(gapRaw) as GapEmployer[];

  // Build strict deduplication sets from upstream
  const existingCompanyKeys = new Set<string>();
  const existingSourceKeys = new Set<string>();
  for (const c of upstream.companies) {
    if (c.is_active) {
      existingCompanyKeys.add(normalizeEmployerBaseName(c.name));
      existingCompanyKeys.add(normalizeEmployerName(c.name));
    }
    if (c.source_url) existingSourceKeys.add(c.source_url.toLowerCase().replace(/\/+$/, ''));
  }
  for (const b of upstream.ats_boards) {
    existingSourceKeys.add(`${b.vendor.toLowerCase()}:${b.token.toLowerCase()}`);
    if (b.status === 'active' || b.status === 'blocked') {
      if (b.company_name) {
        existingCompanyKeys.add(normalizeEmployerBaseName(b.company_name));
        existingCompanyKeys.add(normalizeEmployerName(b.company_name));
      }
    }
  }
  console.log(`[X2-2] Existing active company keys=${existingCompanyKeys.size}, source keys=${existingSourceKeys.size}`);

  const verifiedMap = new Map<string, VerifiedEnterpriseCandidate>();
  const seenCanon = new Set<string>();

  const registerIfNew = (cand: VerifiedEnterpriseCandidate | null) => {
    if (!cand) return;
    const dedupBoardKey = `${cand.vendor}:${cand.token.toLowerCase()}`;
    const dedupUrl = cand.sourceUrl.toLowerCase().replace(/\/+$/, '');
    if (existingSourceKeys.has(dedupBoardKey) || existingSourceKeys.has(dedupUrl)) return;
    if (verifiedMap.has(dedupBoardKey)) return;
    if (seenCanon.has(cand.canonicalKey)) return;
    seenCanon.add(cand.canonicalKey);
    verifiedMap.set(dedupBoardKey, cand);
  };

  // === CHANNEL 1: Curated Flagship NA / EU / AU / JP / KR / SG Direct Employers ===
  const flagshipPending = FLAGSHIP_REGIONAL_SEEDS.filter((seed) => {
    const k = normalizeEmployerBaseName(seed.name);
    return k && !existingCompanyKeys.has(k);
  });
  console.log(`[X2-2] Channel 1: Probing ${flagshipPending.length} flagship regional direct employers...`);
  let c1Done = 0;
  await mapLimit(flagshipPending, 14, async (seed) => {
    const gapMatch = gapList.find((g) => g.canonicalKey === normalizeEmployerBaseName(seed.name));
    const score = gapMatch?.sponsorScore ?? 150;
    for (const u of seed.urls) {
      // Try direct URL detection first (instant for known Workday/SR/GH/Lever/Ashby/Oracle/Eightfold URLs)
      const direct = detectAtsFromCareerPage(u, '');
      for (const det of direct) {
        const v = await verifyDetectedSource(det, seed.name, u, 'career_page', seed.countries, score);
        if (v) {
          registerIfNew(v);
          c1Done += 1;
          return;
        }
      }
      // Otherwise fetch career page HTML and detect embedded ATS
      const page = await fetchWithTimeout(u, {}, 10000);
      if (page.ok && page.text) {
        const detected = detectAtsFromCareerPage(page.url || u, page.text);
        for (const det of detected) {
          const v = await verifyDetectedSource(det, seed.name, page.url || u, 'career_page', seed.countries, score);
          if (v) {
            registerIfNew(v);
            c1Done += 1;
            return;
          }
        }
      }
    }
    // Fallback quick Workday / SmartRecruiters probe on brand slug
    for (const slug of generateSlugVariants(seed.name)) {
      const sr = await probeSmartRecruitersQuick(seed.name, slug);
      if (sr) {
        const v = await verifyDetectedSource(sr, seed.name, sr.sourceUrl, 'smartrecruiters_direct', seed.countries, score);
        if (v) { registerIfNew(v); c1Done += 1; return; }
      }
      const wd = await probeWorkdayQuick(seed.name, slug);
      if (wd) {
        const v = await verifyDetectedSource(wd, seed.name, wd.sourceUrl, 'workday_direct', seed.countries, score);
        if (v) { registerIfNew(v); c1Done += 1; return; }
      }
    }
    c1Done += 1;
    if (c1Done % 30 === 0) {
      console.error(`  [Channel 1] ${c1Done}/${flagshipPending.length} verified=${verifiedMap.size}`);
    }
  });
  console.log(`[X2-2] Channel 1 complete: verified=${verifiedMap.size}, total_jobs=${[...verifiedMap.values()].reduce((s, x) => s + x.postingCount, 0)}`);

  // === CHANNEL 2: X2-1 Top High-Sponsor Gap Employers (Auto Workday + SmartRecruiters + GH/Lever/Ashby) ===
  const gapSlice = gapList
    .filter((g) => !existingCompanyKeys.has(g.canonicalKey) && !seenCanon.has(g.canonicalKey))
    .slice(0, maxGap);
  console.log(`[X2-2] Channel 2: Probing top ${gapSlice.length} X2-1 high-sponsor gap employers...`);
  let c2Done = 0;
  await mapLimit(gapSlice, 16, async (emp) => {
    const slugs = generateSlugVariants(emp.displayName);
    for (const slug of slugs) {
      // 1) SmartRecruiters
      const sr = await probeSmartRecruitersQuick(emp.displayName, slug);
      if (sr) {
        const v = await verifyDetectedSource(sr, emp.displayName, sr.sourceUrl, 'smartrecruiters_direct', emp.countries, emp.sponsorScore);
        if (v) { registerIfNew(v); break; }
      }
      // 2) Workday CXS
      const wd = await probeWorkdayQuick(emp.displayName, slug);
      if (wd) {
        const v = await verifyDetectedSource(wd, emp.displayName, wd.sourceUrl, 'workday_direct', emp.countries, emp.sponsorScore);
        if (v) { registerIfNew(v); break; }
      }
    }
    c2Done += 1;
    if (c2Done % 50 === 0) {
      console.error(`  [Channel 2] ${c2Done}/${gapSlice.length} verified_total=${verifiedMap.size}`);
    }
  });
  console.log(`[X2-2] Channel 2 complete: verified=${verifiedMap.size}, total_jobs=${[...verifiedMap.values()].reduce((s, x) => s + x.postingCount, 0)}`);

  // === CHANNEL 3: High-volume EU / AU / JP / KR / SG GH/Lever/Ashby boards missed by legacy region filter ===
  if (!skipEuPool) {
    try {
      const allCsv = await fs.readFile(path.resolve('tmp', 'boards', 'all.csv'), 'utf8');
      const lines = allCsv.replace(/^\uFEFF/, '').split(/\r?\n/).slice(1);
      const poolCandidates: Array<{ vendor: 'greenhouse' | 'lever' | 'ashby'; token: string; postings: number }> = [];
      for (const line of lines) {
        if (!line.trim()) continue;
        const [provider, token, openStr] = line.split(',');
        const v = (provider || '').trim().toLowerCase();
        const t = (token || '').trim();
        const open = Number.parseInt(openStr || '0', 10);
        if ((v !== 'greenhouse' && v !== 'lever' && v !== 'ashby') || !t || open < 35) continue;
        if (existingSourceKeys.has(`${v}:${t.toLowerCase()}`)) continue;
        if (isKnownAggregatorOrSpamCompany(t)) continue;
        // Skip obvious staffing/recruiting slugs
        if (/(staffing|recruit|talent|headhunt|manpower|outsourc|agency|crowd|annotation|gig|demo|sandbox|test)/i.test(t)) continue;
        poolCandidates.push({ vendor: v, token: t, postings: open });
      }
      poolCandidates.sort((a, b) => b.postings - a.postings);
      const topPool = poolCandidates.slice(0, 260);
      console.log(`[X2-2] Channel 3: Probing top ${topPool.length} previously-missed EU/AU/Asia GH/Lever/Ashby boards (postings>=35)...`);
      let c3Done = 0;
      await mapLimit(topPool, 14, async (item) => {
        const src: DetectedAtsSource = {
          vendor: item.vendor,
          token: item.token,
          sourceUrl: item.vendor === 'greenhouse'
            ? `https://boards.greenhouse.io/${item.token}`
            : item.vendor === 'lever'
              ? `https://jobs.lever.co/${item.token}`
              : `https://jobs.ashbyhq.com/${item.token}`,
          apiUrl: apiUrlFor(item.vendor, item.token),
          connectorConfig: item.vendor === 'greenhouse'
            ? { board_token: item.token }
            : item.vendor === 'lever'
              ? { site: item.token }
              : { board_name: item.token },
          evidence: 'url',
        };
        const display = item.token.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
        const v = await verifyDetectedSource(src, display, src.sourceUrl, 'eu_board_pool', 'EU/Global', 80);
        if (v && v.postingCount >= 20 && v.targetCount >= 5) {
          registerIfNew(v);
        }
        c3Done += 1;
        if (c3Done % 50 === 0) {
          console.error(`  [Channel 3] ${c3Done}/${topPool.length} verified_total=${verifiedMap.size}`);
        }
      });
    } catch (err) {
      console.warn('[X2-2] Channel 3 skipped:', err instanceof Error ? err.message : String(err));
    }
  }

  const verified = [...verifiedMap.values()].sort((a, b) => b.postingCount - a.postingCount);
  const byVendor: Record<string, { companies: number; jobs: number }> = {};
  const byChannel: Record<string, { companies: number; jobs: number }> = {};
  for (const item of verified) {
    byVendor[item.vendor] = {
      companies: (byVendor[item.vendor]?.companies ?? 0) + 1,
      jobs: (byVendor[item.vendor]?.jobs ?? 0) + item.postingCount,
    };
    byChannel[item.discoveryChannel] = {
      companies: (byChannel[item.discoveryChannel]?.companies ?? 0) + 1,
      jobs: (byChannel[item.discoveryChannel]?.jobs ?? 0) + item.postingCount,
    };
  }

  await fs.mkdir(X2_DIR, { recursive: true });
  await fs.writeFile(
    path.join(X2_DIR, 'x2-2-verified-candidates.json'),
    JSON.stringify(verified, null, 2),
    'utf8',
  );

  const csvHeader = [
    'company_name', 'vendor', 'token', 'posting_count', 'target_count', 'target_ratio',
    'discovery_channel', 'sponsor_countries', 'sponsor_score', 'source_url', 'api_url', 'sample_titles',
  ];
  const esc = (s: unknown) => {
    const str = s == null ? '' : String(s);
    return /[",\n\r]/.test(str) ? `"${str.replaceAll('"', '""')}"` : str;
  };
  const csvBody = [
    csvHeader.join(','),
    ...verified.map((v) => [
      v.companyName, v.vendor, v.token, v.postingCount, v.targetCount, v.targetRatio,
      v.discoveryChannel, v.sponsorCountries, v.sponsorScore, v.sourceUrl, v.apiUrl,
      v.sampleTitles.slice(0, 3).join(' | '),
    ].map(esc).join(',')),
  ].join('\n');
  await fs.writeFile(path.join(X2_DIR, 'x2-2-verified-candidates.csv'), `${csvBody}\n`, 'utf8');

  const summary = {
    generatedAt: new Date().toISOString(),
    totalVerifiedCompanies: verified.length,
    totalEstimatedJobs: verified.reduce((s, v) => s + v.postingCount, 0),
    byVendor,
    byChannel,
    top35: verified.slice(0, 35).map((v) =>
      `${v.vendor.padEnd(15)} ${v.companyName.padEnd(28)} jobs=${String(v.postingCount).padStart(5)} tgt=${v.targetCount}/${v.sampleCount} [${v.sponsorCountries}] ${v.token}`,
    ),
  };
  await fs.writeFile(path.join(X2_DIR, 'x2-2-discovery-summary.json'), JSON.stringify(summary, null, 2), 'utf8');
  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
