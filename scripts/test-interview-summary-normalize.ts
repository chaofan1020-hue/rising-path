import assert from 'node:assert/strict';
import {
  extractSummaryJson,
  normalizeSummaryReport,
  type SummaryPanelMember,
  type SummaryMessageLike,
} from '../src/lib/interview-summary-normalize';

const panel3: SummaryPanelMember[] = [
  { id: 19, name: 'Maria Gonzales', company: 'NiCE', personality: 'direct', round: 1, roleLabel: '一面', archetypeLabel: '压力型' },
  { id: 90, name: 'Kenji Sato', company: 'NiCE', personality: 'analytical', round: 2, roleLabel: '二面', archetypeLabel: '深度型' },
  { id: 44, name: 'Claire Wu', company: 'NiCE', personality: 'strategic', round: 3, roleLabel: '终面', archetypeLabel: '高管型' },
];

const earlyEndedMessages: SummaryMessageLike[] = [
  { role: 'interviewer', interviewerId: 19, round: 1, content: 'Tell me about your latency project.' },
  { role: 'candidate', interviewerId: 19, round: 1, content: '我负责过缓存优化。' },
  { role: 'interviewer', interviewerId: 19, round: 1, content: 'What was the bottleneck?' },
  { role: 'candidate', interviewerId: 19, round: 1, content: '主要是数据库热点。' },
  { role: 'interviewer', interviewerId: 19, round: 1, content: 'We will bring in the next interviewer.' },
  { role: 'interviewer', interviewerId: 90, round: 2, content: 'We will wrap up here.' },
];

// 1) Session-40 style early-ended 3-round gauntlet with markdown fences, trailing comma,
//    only 2 committee entries returned, empty keyMoment.answer, float scores, extra keys, and 1-based msgIndex=6.
const messyLlmOutput = `\`\`\`json
{
  "extraField": true,
  "verdict": {
    "pass": false,
    "vote": "0:3",
    "grade": "D",
    "hireLevel": "No Hire",
    "headline": "第一轮未展开核心细节，面试提前结束。"
  },
  "committee": [
    {
      "interviewerId": 19,
      "tags": ["追问型"],
      "grade": "C-",
      "attitude": "不推荐",
      "comment": "回答过于简略。",
      "keyMoment": { "question": "What was the bottleneck?", "answer": "主要是数据库热点。", "note": "缺少指标" }
    },
    {
      "interviewerId": 90,
      "tags": ["未展开"],
      "grade": "D",
      "attitude": "保留意见",
      "comment": "本轮未作答。",
      "keyMoment": { "question": "We will wrap up here.", "answer": "", "note": "" }
    }
  ],
  "radar": [
    { "dimension": "技术硬实力", "score": 58.6, "grade": "D", "diagnosis": "深度不足" },
    { "dimension": "逻辑表达", "score": 60, "grade": "D", "diagnosis": "偏简略" },
    { "dimension": "抗压控制", "score": 55, "grade": "D", "diagnosis": "节奏偏乱" },
    { "dimension": "沟通共情", "score": 62, "grade": "D", "diagnosis": "互动有限" },
    { "dimension": "文化匹配", "score": 64, "grade": "D", "diagnosis": "展示不足" }
  ],
  "highlights": {
    "mistakes": [
      { "title": "缺少量化指标", "scene": "回答数据库热点时未给数据", "consequence": "说服力不足", "coach": "补充 QPS 与延迟数据" }
    ],
    "best": { "title": "快速定位热点方向", "scene": "指出数据库热点", "effect": "方向正确", "coach": "继续展开排查过程" }
  },
  "actionPlan": {
    "immediate": ["整理 2 个核心项目指标"],
    "practice": ["专项练习追问拆解"],
    "reading": ["STAR 表达手册"]
  },
  "annotations": [
    { "msgIndex": 6, "label": "提前结束", "note": "建议完整作答" },
  ]
}
\`\`\``;

const extracted = extractSummaryJson(messyLlmOutput);
assert.ok(extracted, 'extractSummaryJson should handle fenced JSON with trailing commas');

const normalized = normalizeSummaryReport(extracted, panel3, earlyEndedMessages, 'zh');
assert.equal(normalized.ok, true, 'early-ended 3-round gauntlet report should normalize cleanly');
if (normalized.ok) {
  assert.equal(normalized.data.committee.length, 3, 'all 3 panel members should be covered');
  assert.equal(normalized.data.committee[2].interviewerId, 44, 'unreached Round 3 interviewer should be synthesized');
  assert.ok(normalized.data.committee[1].keyMoment.answer.length > 0, 'empty keyMoment.answer should get safe fallback');
  assert.equal(normalized.data.radar.length, 6, 'radar should always have 6 dimensions');
  assert.equal(normalized.data.radar[0].score, 59, 'float radar score should round to integer');
  assert.equal(normalized.data.annotations[0].msgIndex, 5, 'out-of-bounds 1-based msgIndex=6 should clamp to max index 5');
}

// 2) Completely invalid non-report JSON must still fail cleanly
const rejected = normalizeSummaryReport({ hello: 'world' }, panel3, earlyEndedMessages, 'zh');
assert.equal(rejected.ok, false, 'non-report JSON object should be rejected');

console.log('interview-summary-normalize tests passed');
