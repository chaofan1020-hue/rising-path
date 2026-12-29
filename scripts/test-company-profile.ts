import assert from 'node:assert/strict';

import {
  cleanDescription,
  employeeCountFromText,
  extractCompanyProfile,
  hqFromText,
  inferIndustries,
  pickAboutLinks,
  sizeBandFromCount,
} from '../src/lib/company-profile';

const orgHtml = `<!doctype html><html><head>
<title>Acme Robotics | Industrial Automation</title>
<meta property="og:site_name" content="Acme Robotics">
<meta name="description" content="Acme Robotics builds autonomous warehouse robots for manufacturers.">
<script type="application/ld+json">
{"@context":"https://schema.org","@graph":[
  {"@type":"Organization","name":"Acme Robotics","description":"Acme Robotics designs autonomous mobile robots for warehouses and factories.",
   "address":{"@type":"PostalAddress","addressLocality":"San Jose","addressRegion":"CA","addressCountry":"United States"},
   "numberOfEmployees":{"@type":"QuantitativeValue","value":420}}
]}
</script></head><body><p>We are headquartered in San Jose, California.</p></body></html>`;

const acme = extractCompanyProfile(orgHtml, 'https://acme.example.com/about', 'Acme Robotics');
assert.equal(acme.description, 'Acme Robotics designs autonomous mobile robots for warehouses and factories.');
assert.equal(acme.hq, 'San Jose, CA, United States');
assert.equal(acme.sizeBand, '201-500');
assert.deepEqual(acme.industries, ['Manufacturing']);
assert.equal(acme.confidence, 'ok');

// 无 JSON-LD 时退回 meta description；&amp; 要还原
const metaOnly = `<html><head><title>About WelbeHealth</title>
<meta property="og:title" content="About WelbeHealth">
<meta name="description" content="WelbeHealth&#39;s PACE program provides all-inclusive senior care &amp; support.">
</head><body></body></html>`;
const welbe = extractCompanyProfile(metaOnly, 'https://welbehealth.com/about/', 'WelbeHealth');
assert.equal(welbe.description, "WelbeHealth's PACE program provides all-inclusive senior care & support.");
assert.deepEqual(welbe.industries, ['Healthcare']);
assert.equal(welbe.confidence, 'ok');

// 抓不到描述时进 review，且不能被垃圾描述混过去
const junk = `<html><head><title>Banner Bank</title>
<meta name="description" content="Please enable JavaScript and accept cookies to continue.">
</head><body></body></html>`;
const banner = extractCompanyProfile(junk, 'https://bannerbank.com/', 'Banner Bank');
assert.equal(banner.description, null);
assert.equal(banner.confidence, 'review');
assert.ok(banner.reasons.includes('no description'));

// 标题不确认公司 → review
const wrongTitle = `<html><head><title>Careers at Somewhere Else</title>
<meta name="description" content="Join our growing team of engineers building payment infrastructure.">
</head><body></body></html>`;
const wrong = extractCompanyProfile(wrongTitle, 'https://example.com/about', 'Acme Robotics');
assert.equal(wrong.confidence, 'review');
assert.ok(wrong.reasons.includes('title 未确认公司'));

// 总部正则
assert.equal(hqFromText('The company is headquartered in Paris, France, and employs 2,000 people.'), 'Paris, France');
assert.equal(hqFromText('Our global headquarters is located in Tokyo.'), 'Tokyo');
assert.equal(hqFromText('Headquartered in San Francisco, with offices around the world.'), 'San Francisco');
assert.equal(hqFromText('We are based all over the world.'), null);
// 区域总部不算总部
assert.equal(hqFromText('Our European headquarters is located in Amsterdam.'), null);
// 地名不能跨句吞进去
assert.equal(hqFromText('Woolpert is headquartered in Denver, Colorado. Jviation was a progressive airport planning firm.'), 'Denver, Colorado');

// 人数与分档
assert.equal(employeeCountFromText('Bosch employs over 400,000 people worldwide.'), 400000);
assert.equal(employeeCountFromText('A team of 25 engineers.'), 25);
assert.equal(employeeCountFromText('Founded in 1995.'), null);
assert.equal(sizeBandFromCount(420), '201-500');
assert.equal(sizeBandFromCount(7), '1-10');
assert.equal(sizeBandFromCount(12000), '10,001+');
assert.equal(sizeBandFromCount(null), null);

// 行业：定义性名词才落地，泛泛而谈留空
assert.deepEqual(inferIndustries('Stripe is a financial services platform for payments.'), ['Financial Services']);
assert.deepEqual(inferIndustries('Banner is one of the West’s most-loved banks.'), ['Banking']);
assert.ok(inferIndustries('We build software for hospitals and clinics.').length >= 1);
assert.deepEqual(inferIndustries('We make the world a better place.'), []);
// 客户行业不是自己的行业
assert.deepEqual(inferIndustries('We power the largest network of banks and credit unions.'), []);
// "publisher" 太泛（Canonical/impact.com 被误判成媒体），只有明确的媒体名词才算
assert.deepEqual(inferIndustries('The publisher of Ubuntu and provider of open source security.'), []);
// 商用车也是汽车行业
assert.deepEqual(inferIndustries('Harbinger designs and manufactures electric and hybrid commercial vehicles.'), ['Automotive']);

// "covered by insurance" 是在说付款方式，不是在说自己是保险公司
assert.deepEqual(inferIndustries('Online psychiatry covered by insurance.'), ['Healthcare']);
// 保险经纪/保险公司才算保险（brokerage 也会同时命中 Financial Services，顺序不作断言）
assert.deepEqual(
  [...inferIndustries('IMA is a national insurance brokerage and financial services firm.')].sort(),
  ['Financial Services', 'Insurance'],
);
// 配送服务算物流
assert.deepEqual(inferIndustries('Zipline runs the largest drone delivery service in the world.'), ['Transportation & Logistics']);

// Stage U8-9 回归：禁止把 AI / Cloud / Fintech / Space / Biotech / Security 公司的
// "infrastructure" / "shipping" / "payments" / "construction" 误判成地产或物流
assert.deepEqual(
  inferIndustries('Nooks is the Revenue Agent Platform where human sellers and AI agents work together to drive pipeline and win more deals. Sellers and agents operate within a single platform, sharing account context and infrastructure across the entire revenue lifecycle.'),
  ['Artificial Intelligence'],
);
assert.deepEqual(
  inferIndustries('LangChain is the platform companies use to own their agent intelligence, from open source frameworks to production infrastructure.'),
  ['Artificial Intelligence'],
);
const tensorwaveInd = inferIndustries('TensorWave is an AMD-exclusive GPU cloud provider, a neocloud delivering AI training and inference infrastructure.');
assert.equal(tensorwaveInd[0], 'Artificial Intelligence');
assert.equal(tensorwaveInd.includes('Real Estate & Construction'), false);
assert.deepEqual(
  inferIndustries('Intuitive Machines, Inc. is an American space exploration company headquartered in Houston, Texas. Today the company offers lunar surface access and infrastructure-as-a-service.'),
  ['Aerospace & Defense'],
);
assert.deepEqual(
  inferIndustries('Plasmidsaurus is the sequencing infrastructure for modern biology.'),
  ['Pharmaceuticals & Biotech'],
);
assert.deepEqual(
  inferIndustries('Keyfactor is the leader in trust infrastructure for enterprise identity verification.'),
  ['Cybersecurity'],
);
const nexhealthInd = inferIndustries('NexHealth is the operating system for the dental and medical front office. Scheduling, Forms, Communications, Payments, Verification and Insights, synced to the practice management system or EHR.');
assert.equal(nexhealthInd[0], 'Healthcare');
assert.equal(nexhealthInd.includes('Financial Services'), false);
assert.deepEqual(
  inferIndustries('Major League Baseball (MLB) is a professional baseball league in North America composed of 30 teams.'),
  ['Media & Entertainment'],
);
assert.deepEqual(
  inferIndustries('AEVEX designs and delivers autonomous precision strike systems to dominate the modern battlespace.'),
  ['Aerospace & Defense'],
);
// 裸 shipping / construction / infrastructure / health insurance 不得触发错误行业
assert.deepEqual(
  inferIndustries('We move fast, shipping features every day with comprehensive benefits include health insurance and 401(k).'),
  [],
);
assert.deepEqual(
  inferIndustries('Food bank supporting local families across the community.'),
  [],
);
assert.equal(
  inferIndustries('FactSet Research Systems Inc., trading as FactSet, is an American financial data and software company.')[0],
  'Financial Services',
);
assert.equal(
  inferIndustries('Logistics software and freight brokerage company based in Chicago.')[0],
  'Transportation & Logistics',
);
assert.equal(
  inferIndustries('Train and scale AI on NVIDIA GPUs. Launch on-demand instances or reserve a cluster.')[0],
  'Artificial Intelligence',
);
assert.equal(
  inferIndustries('Cresta is the AI operating system for customer experience, where human and AI agents work together.')[0],
  'Artificial Intelligence',
);

// meta description 以 "About X |" 开头时去掉标题前缀
assert.equal(cleanDescription('About Canonical |The publisher of Ubuntu and open source security.').value, 'The publisher of Ubuntu and open source security.');
assert.equal(cleanDescription('About us | We build robots for warehouses.').value, 'We build robots for warehouses.');
// 常见命名实体要还原（&mdash; &reg; 等）
assert.equal(cleanDescription('Drive innovation with open source &mdash; supported &amp; simple.').value, 'Drive innovation with open source — supported & simple.');

// about 链接排序：新闻页要排到 /about-us 后面，外站与锚点丢弃
const linksHtml = `<html><body>
<a href="https://other.example.com/about">About us</a>
<a href="/about-us/news/banner-is-top-bank">Banner news</a>
<a href="/about-us">About Banner</a>
<a href="#about">About</a>
<a href="/company/leadership">Leadership</a>
<a href="/company">Company</a>
</body></html>`;
const links = pickAboutLinks(linksHtml, 'https://bannerbank.com/');
assert.equal(links[0], 'https://bannerbank.com/about-us');
assert.ok(links.includes('https://bannerbank.com/company'));
assert.equal(links.some((u) => u.includes('/news/')), false);
assert.equal(links.some((u) => u.includes('other.example.com')), false);

// 正文段落才算数：菜单里的 logistics/software 不能左右行业判断
const navNoise = `<html><head><title>Bosch Global</title>
<meta name="description" content="The Bosch Group is a leading global supplier of technology and services.">
</head><body>
<nav><a href="/logistics">Logistics services</a><a href="/software">Software solutions</a></nav>
<p>Our values reflect the manner in which we run our business: our professional ethics in dealing with our business partners, investors, employees, and society.</p>
<p>Bosch employs roughly 400,000 associates worldwide and is headquartered in Gerlingen-Schillerhöhe, Germany.</p>
</body></html>`;
const bosch = extractCompanyProfile(navNoise, 'https://www.bosch.com/company/', 'Bosch');
assert.deepEqual(bosch.industries, []);
assert.equal(bosch.sizeBand, '10,001+');
assert.equal(bosch.hq, 'Gerlingen-Schillerhöhe, Germany');

// 长描述截断到 300 字以内
const longDesc = `<html><head><title>Acme Robotics</title>
<meta name="description" content="${'Acme Robotics builds robots for warehouses. '.repeat(12)}">
</head><body></body></html>`;
const long = extractCompanyProfile(longDesc, 'https://acme.example.com/', 'Acme Robotics');
assert.ok(long.description && long.description.length <= 301);

console.log('company profile tests passed');
