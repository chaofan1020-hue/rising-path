// Curated vocabulary for deterministic job-description keyword extraction.
// Deliberately finite: every entry is a term that recruiter-written job descriptions commonly name explicitly.
// Terms outside this vocabulary are still picked up by the pattern / token rules in jd-keywords.ts.

import type { KeywordCategory } from './types';

/** [display name, category]. The display name is what the UI shows and what the resume is matched against. */
export const HARD_LEXICON: ReadonlyArray<readonly [string, KeywordCategory]> = [
  // ---- languages
  ['Python', 'tool'], ['Java', 'tool'], ['JavaScript', 'tool'], ['TypeScript', 'tool'], ['C++', 'tool'],
  ['C#', 'tool'], ['.NET', 'tool'], ['Go', 'tool'], ['Golang', 'tool'], ['Rust', 'tool'], ['Kotlin', 'tool'],
  ['Swift', 'tool'], ['R', 'tool'], ['MATLAB', 'tool'], ['Scala', 'tool'], ['SQL', 'tool'], ['Bash', 'tool'],
  ['PowerShell', 'tool'], ['Perl', 'tool'], ['PHP', 'tool'], ['Ruby', 'tool'], ['Dart', 'tool'], ['Lua', 'tool'],
  ['Solidity', 'tool'], ['VBA', 'tool'], ['SAS', 'tool'], ['Stata', 'tool'], ['HTML', 'tool'], ['CSS', 'tool'],
  ['C', 'tool'],
  // ---- ML / data
  ['Machine Learning', 'method'], ['Deep Learning', 'method'], ['Natural Language Processing', 'method'],
  ['Computer Vision', 'method'], ['Large Language Model', 'technical'], ['LLM', 'technical'],
  ['Retrieval-Augmented Generation', 'technical'], ['RAG', 'technical'], ['Fine-tuning', 'method'],
  ['LoRA', 'tool'], ['SFT', 'method'], ['Prompt Engineering', 'method'], ['Quantization', 'technical'],
  ['Transformer Architecture', 'technical'], ['Attention Mechanism', 'technical'], ['BERT', 'tool'],
  ['RoBERTa', 'tool'], ['GPT', 'tool'], ['TensorFlow', 'tool'], ['Keras', 'tool'], ['PyTorch', 'tool'],
  ['PyTorch Distributed', 'tool'], ['JAX', 'tool'], ['DeepSpeed', 'tool'], ['FlashAttention', 'tool'],
  ['Hugging Face', 'tool'], ['vLLM', 'tool'], ['Triton', 'tool'], ['CUDA', 'tool'], ['GPU', 'technical'],
  ['ONNX', 'tool'], ['MLflow', 'tool'], ['Weights & Biases', 'tool'], ['OpenCV', 'tool'], ['spaCy', 'tool'],
  ['NLTK', 'tool'], ['Information Retrieval', 'method'], ['Distributed Training', 'method'],
  ['Model Evaluation', 'method'], ['A/B Testing', 'method'], ['Feature Engineering', 'method'],
  ['Reinforcement Learning', 'method'], ['Recommendation System', 'technical'], ['Time Series', 'method'],
  ['Forecasting', 'method'], ['Statistical Modeling', 'method'], ['Hypothesis Testing', 'method'],
  ['Causal Inference', 'method'], ['NumPy', 'tool'], ['pandas', 'tool'], ['Polars', 'tool'], ['SciPy', 'tool'],
  ['scikit-learn', 'tool'], ['XGBoost', 'tool'], ['LightGBM', 'tool'], ['Spark', 'tool'], ['PySpark', 'tool'],
  ['Hadoop', 'tool'], ['Hive', 'tool'], ['Airflow', 'tool'], ['Databricks', 'tool'], ['dbt', 'tool'],
  ['Flink', 'tool'], ['Kafka', 'tool'], ['ETL', 'method'], ['ELT', 'method'], ['Data Pipeline', 'technical'],
  ['Data Modeling', 'method'], ['Data Warehouse', 'technical'], ['Dimensional Modeling', 'method'],
  ['Snowflake', 'tool'], ['BigQuery', 'tool'], ['Redshift', 'tool'], ['Presto', 'tool'], ['Trino', 'tool'],
  ['Tableau', 'tool'], ['Power BI', 'tool'], ['Looker', 'tool'], ['Qlik', 'tool'], ['Excel', 'tool'],
  ['Data Visualization', 'method'], ['Data Analysis', 'method'], ['Statistical Analysis', 'method'],
  ['Data Structures', 'technical'], ['Algorithms', 'technical'], ['Python', 'tool'],
  // ---- backend / cloud / infra
  ['Distributed Systems', 'technical'], ['Microservices', 'method'], ['REST API', 'technical'],
  ['GraphQL', 'tool'], ['gRPC', 'tool'], ['API Design', 'method'], ['System Design', 'method'],
  ['Object-Oriented Programming', 'method'], ['Functional Programming', 'method'], ['Node.js', 'tool'],
  ['Express', 'tool'], ['NestJS', 'tool'], ['Django', 'tool'], ['Flask', 'tool'], ['FastAPI', 'tool'],
  ['Spring Boot', 'tool'], ['ASP.NET', 'tool'], ['Ruby on Rails', 'tool'], ['PostgreSQL', 'tool'],
  ['MySQL', 'tool'], ['MongoDB', 'tool'], ['Redis', 'tool'], ['DynamoDB', 'tool'], ['Elasticsearch', 'tool'],
  ['ClickHouse', 'tool'], ['Cassandra', 'tool'], ['Message Queue', 'technical'], ['RabbitMQ', 'tool'],
  ['Event-Driven Architecture', 'technical'], ['AWS', 'tool'], ['GCP', 'tool'], ['Azure', 'tool'],
  ['Google Cloud Platform', 'tool'], ['Docker', 'tool'], ['Kubernetes', 'tool'], ['K8s', 'tool'],
  ['Terraform', 'tool'], ['Ansible', 'tool'], ['CI/CD', 'method'], ['Jenkins', 'tool'],
  ['GitHub Actions', 'tool'], ['DevOps', 'method'], ['MLOps', 'method'], ['Observability', 'technical'],
  ['Linux', 'tool'], ['Nginx', 'tool'], ['WebSockets', 'technical'],
  // ---- frontend / mobile
  ['React', 'tool'], ['React Native', 'tool'], ['Vue', 'tool'], ['Angular', 'tool'], ['Next.js', 'tool'],
  ['Svelte', 'tool'], ['Redux', 'tool'], ['Tailwind', 'tool'], ['Webpack', 'tool'], ['Vite', 'tool'],
  ['Figma', 'tool'], ['UX Research', 'method'], ['Accessibility', 'method'], ['WCAG', 'technical'],
  ['iOS', 'tool'], ['Android', 'tool'], ['Flutter', 'tool'],
  // ---- security / networks
  ['Cybersecurity', 'domain'], ['Penetration Testing', 'method'], ['Network Security', 'domain'],
  ['Cryptography', 'domain'], ['SIEM', 'tool'], ['Splunk', 'tool'], ['Incident Response', 'method'],
  ['Risk Assessment', 'method'], ['Compliance', 'domain'], ['GDPR', 'domain'], ['TCP/IP', 'technical'],
  // ---- testing / ways of working
  ['Unit Testing', 'method'], ['Integration Testing', 'method'], ['End-to-End Testing', 'method'],
  ['Test Automation', 'method'], ['Jest', 'tool'], ['Pytest', 'tool'], ['Playwright', 'tool'],
  ['Cypress', 'tool'], ['Selenium', 'tool'], ['Postman', 'tool'], ['Jira', 'tool'], ['Confluence', 'tool'],
  ['Git', 'tool'], ['GitHub', 'tool'], ['Agile', 'method'], ['Scrum', 'method'], ['Kanban', 'method'],
  ['Code Review', 'method'], ['Technical Writing', 'method'], ['Automation', 'method'], ['Scripting', 'method'],
  // ---- product / growth
  ['Product Management', 'domain'], ['Product Strategy', 'domain'], ['Product Roadmap', 'domain'],
  ['User Research', 'method'], ['User Interviews', 'method'], ['Wireframing', 'method'],
  ['Prototyping', 'method'], ['Amplitude', 'tool'], ['Mixpanel', 'tool'], ['Google Analytics', 'tool'],
  ['Go-to-Market', 'domain'], ['GTM', 'domain'], ['Pricing', 'domain'], ['Monetization', 'domain'],
  ['OKR', 'method'], ['KPI', 'technical'],
  // ---- finance / consulting / business
  ['Financial Modeling', 'method'], ['Valuation', 'method'], ['DCF', 'method'], ['LBO', 'method'],
  ['M&A', 'domain'], ['Financial Statement Analysis', 'method'], ['Accounting', 'domain'], ['Audit', 'domain'],
  ['Budgeting', 'method'], ['FP&A', 'domain'], ['Credit Analysis', 'method'], ['Risk Management', 'domain'],
  ['Portfolio Management', 'domain'], ['Derivatives', 'domain'], ['Fixed Income', 'domain'],
  ['Market Research', 'method'], ['Competitive Analysis', 'method'], ['Business Analysis', 'method'],
  ['Business Intelligence', 'domain'], ['Consulting', 'domain'], ['Supply Chain', 'domain'],
  ['ERP', 'tool'], ['SAP', 'tool'], ['NetSuite', 'tool'], ['Salesforce', 'tool'], ['HubSpot', 'tool'],
  ['CRM', 'tool'], ['Customer Success', 'domain'], ['Business Development', 'domain'],
  ['Partnerships', 'domain'], ['Account Management', 'domain'],
  // ---- marketing / content
  ['Digital Marketing', 'domain'], ['SEO', 'method'], ['SEM', 'method'], ['Google Ads', 'tool'],
  ['Content Marketing', 'domain'], ['Social Media', 'domain'], ['Email Marketing', 'domain'],
  ['Brand Marketing', 'domain'], ['Marketing Analytics', 'domain'], ['Copywriting', 'method'],
  // ---- biotech / healthcare / research methods
  ['Molecular Biology', 'domain'], ['Cell Culture', 'method'], ['PCR', 'method'], ['qPCR', 'method'],
  ['Western Blot', 'method'], ['ELISA', 'method'], ['Flow Cytometry', 'method'], ['CRISPR', 'method'],
  ['Next-Generation Sequencing', 'method'], ['NGS', 'method'], ['RNA-seq', 'method'], ['Genomics', 'domain'],
  ['Bioinformatics', 'domain'], ['Proteomics', 'domain'], ['Clinical Research', 'domain'],
  ['Clinical Trials', 'domain'], ['Good Clinical Practice', 'domain'], ['GLP', 'domain'], ['GMP', 'domain'],
  ['Biostatistics', 'domain'], ['Epidemiology', 'domain'], ['Statistical Programming', 'method'],
  ['Drug Discovery', 'domain'], ['Pharmacology', 'domain'], ['Regulatory Affairs', 'domain'],
  ['Literature Review', 'method'], ['Experimental Design', 'method'], ['Data Collection', 'method'],
  ['Qualitative Research', 'method'], ['Quantitative Research', 'method'],
  // ---- engineering (non-software)
  ['Embedded Systems', 'domain'], ['FPGA', 'tool'], ['Verilog', 'tool'], ['CAD', 'tool'],
  ['SolidWorks', 'tool'], ['AutoCAD', 'tool'], ['Simulink', 'tool'], ['SPICE', 'tool'],
  ['Finite Element Analysis', 'method'], ['CFD', 'method'], ['Thermodynamics', 'domain'],
  ['Fluid Dynamics', 'domain'], ['Heat Transfer', 'domain'], ['Control Systems', 'domain'],
  ['Robotics', 'domain'], ['ROS', 'tool'], ['Computer Architecture', 'domain'],
  ['Operating Systems', 'technical'], ['Concurrency', 'technical'], ['Multithreading', 'technical'],
  ['Caching', 'technical'], ['High Availability', 'technical'], ['Scalability', 'technical'],
  ['Database Design', 'method'], ['Cloud Computing', 'domain'], ['Data Engineering', 'domain'],
  ['Full-Stack', 'technical'], ['Frontend', 'technical'], ['Backend', 'technical'],
  ['Mobile Development', 'technical'], ['Web Development', 'technical'], ['API Integration', 'technical'],
];

/** Soft skills and working styles. Low weight in the score; reported separately from hard skills. */
export const SOFT_SKILLS: ReadonlyArray<readonly [string, KeywordCategory]> = [
  ['Communication', 'soft'], ['Written Communication', 'soft'], ['Verbal Communication', 'soft'],
  ['Teamwork', 'soft'], ['Collaboration', 'soft'], ['Problem Solving', 'soft'], ['Analytical Thinking', 'soft'],
  ['Critical Thinking', 'soft'], ['Leadership', 'soft'], ['Mentorship', 'soft'], ['Ownership', 'soft'],
  ['Initiative', 'soft'], ['Adaptability', 'soft'], ['Attention to Detail', 'soft'], ['Time Management', 'soft'],
  ['Prioritization', 'soft'], ['Project Management', 'soft'], ['Stakeholder Management', 'soft'],
  ['Presentation', 'soft'], ['Presentation Skills', 'soft'], ['Storytelling', 'soft'], ['Negotiation', 'soft'],
  ['Creativity', 'soft'], ['Self-starter', 'soft'], ['Fast Learner', 'soft'], ['Work Independently', 'soft'],
  ['Bias for Action', 'soft'], ['Client-facing', 'soft'], ['Customer Service', 'soft'], ['Public Speaking', 'soft'],
  ['Cross-functional Collaboration', 'soft'], ['沟通能力', 'soft'], ['团队合作', 'soft'], ['团队协作', 'soft'],
  ['解决问题', 'soft'], ['分析能力', 'soft'], ['逻辑思维', 'soft'], ['学习能力', 'soft'], ['抗压能力', 'soft'],
  ['责任心', 'soft'], ['执行力', 'soft'], ['领导力', 'soft'], ['项目管理', 'soft'], ['时间管理', 'soft'],
  ['跨部门协作', 'soft'], ['客户沟通', 'soft'],
];

/** Certificates and licences. Reported as "nice to have" unless the JD marks them required. */
export const CREDENTIAL_KEYWORDS: ReadonlyArray<readonly [string, KeywordCategory]> = [
  ['CFA', 'credential'], ['CPA', 'credential'], ['FRM', 'credential'], ['PMP', 'credential'], ['ACCA', 'credential'],
  ['CIMA', 'credential'], ['Series 7', 'credential'], ['Series 63', 'credential'], ['Series 79', 'credential'],
  ['AWS Certified', 'credential'], ['AWS Solutions Architect', 'credential'],
  ['Google Cloud Certified', 'credential'], ['Microsoft Certified', 'credential'], ['CKA', 'credential'],
  ['CISSP', 'credential'], ['CISM', 'credential'], ['USMLE', 'credential'], ['注册会计师', 'credential'],
  ['特许金融分析师', 'credential'], ['法律职业资格', 'credential'], ['执业医师', 'credential'],
];

/** Words that never describe a capability on their own; used to reject pattern-captured phrases. */
export const GENERIC_EN = new Set([
  'experience', 'skill', 'skills', 'ability', 'abilities', 'knowledge', 'understanding', 'background',
  'familiarity', 'proficiency', 'expertise', 'exposure', 'competency', 'strong', 'solid', 'good', 'excellent',
  'great', 'deep', 'basic', 'hands-on', 'working', 'work', 'related', 'relevant', 'similar', 'prior', 'previous',
  'the', 'a', 'an', 'and', 'or', 'with', 'in', 'of', 'using', 'to', 'is', 'are', 'be', 'as', 'such', 'including',
  'etc', 'plus', 'preferred', 'required', 'must', 'have', 'years', 'year', 'degree', 'field', 'equivalent',
  'candidates', 'candidate', 'applicant', 'student', 'students', 'role', 'job', 'position', 'opportunity',
  'team', 'teams', 'fast-paced', 'environment', 'others', 'tools', 'technologies', 'systems', 'solutions',
  'products', 'projects', 'data', 'problems', 'complex', 'new', 'level', 'entry', 'type', 'time', 'internship',
  'full', 'part', 'paid', 'credit', 'minimum', 'maximum', 'least', 'more', 'office', 'remote', 'hybrid',
  'on-site', 'weekly', 'hourly', 'salary', 'benefits', 'equal', 'employer', 'veteran', 'status', 'authorization',
  'authorized', 'visa', 'sponsorship', 'sponsored', 'now', 'within', 'across', 'other', 'less', 'very', 'highly',
  'well', 'also', 'both', 'either', 'not', 'no', 'you', 'your', 'we', 'our', 'their', 'they', 'will', 'can',
  'able', 'being', 'having', 'interest', 'interested', 'passion', 'passionate', 'enthusiasm', 'eager', 'willing',
  'comfortable', 'open', 'learning', 'learn', 'building', 'developing', 'designing', 'applying', 'creating',
  'managing', 'leading', 'operating', 'handling', 'debugging',
]);
