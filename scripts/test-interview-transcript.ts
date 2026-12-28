import assert from 'node:assert/strict';
import {
  isTranscriptLanguageUnexpected,
  mergeRecognizedTranscript,
  sanitizeRecognizedTranscript,
} from '../src/lib/interview-transcript';

assert.equal(mergeRecognizedTranscript('', 'Hello world'), 'Hello world');
assert.equal(mergeRecognizedTranscript('Hello world', 'world from Liorvix'), 'Hello world from Liorvix');
assert.equal(mergeRecognizedTranscript('I led the project', 'led the project'), 'I led the project');
assert.equal(mergeRecognizedTranscript('我负责用户增长', '用户增长和数据分析'), '我负责用户增长和数据分析');
assert.equal(mergeRecognizedTranscript('First answer', 'Second answer'), 'First answer Second answer');

assert.equal(isTranscriptLanguageUnexpected('我负责用户增长和数据分析。', 'en'), true);
assert.equal(isTranscriptLanguageUnexpected('I led growth experiments and analyzed retention.', 'zh'), true);
assert.equal(isTranscriptLanguageUnexpected('I used SQL 和 Python 做分析。', 'zh'), false);
assert.equal(isTranscriptLanguageUnexpected('I used SQL and Python for analysis.', 'en'), false);

// Real regression from English mock interview where Seed-ASR decoded a brief hesitation as "嗯"
assert.equal(
  sanitizeRecognizedTranscript(
    "Yes, I'm sure. 嗯 So, I explain that trade off to stakeholders mainly by what the mistake cost.",
    'en',
  ),
  "Yes, I'm sure. So, I explain that trade off to stakeholders mainly by what the mistake cost.",
);

// Stray fillers with attached CJK punctuation and commas
assert.equal(
  sanitizeRecognizedTranscript('Well, 呃，I think we should automate. 嗯。', 'en'),
  'Well, I think we should automate.',
);
assert.equal(
  sanitizeRecognizedTranscript('First，the risk。And secondly，啊，the plan。', 'en'),
  'First, the risk. And secondly, the plan.',
);

// Standalone vocal fillers in English mode become empty so they don't flash or commit as bogus turns
assert.equal(sanitizeRecognizedTranscript('嗯', 'en'), '');
assert.equal(sanitizeRecognizedTranscript('嗯。', 'en'), '');
assert.equal(sanitizeRecognizedTranscript('呃，嗯哼。', 'en'), '');

// Genuine Chinese sentences spoken during an English interview remain preserved
assert.equal(
  sanitizeRecognizedTranscript('我根本听不懂你在说什么。', 'en'),
  '我根本听不懂你在说什么。',
);

// Chinese interview mode never strips Chinese fillers
assert.equal(
  sanitizeRecognizedTranscript('嗯，我在上一份实习负责过 SQL 和 Python 建模。', 'zh'),
  '嗯，我在上一份实习负责过 SQL 和 Python 建模。',
);

console.log('interview transcript checks passed');
