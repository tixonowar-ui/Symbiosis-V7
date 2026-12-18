import { createHash } from 'node:crypto';
import { fail } from './lib/fail.js';
import { asArray, asObject, type JsonObject } from './lib/json.js';

/** Exact admission objects from ADR 0071; overlapping lobby fields updated by #206 / ADR 0073. */
// Intersecting witnesses include the accepted NPC time/import amendment in ADR 0078.
// Intersecting witnesses include the accepted normal-transfer source amendment in ADR 0079.
// Intersecting witnesses include the accepted frozen-recovery source amendment in ADR 0080.
// Intersecting witnesses include the accepted initial NPC trauma source amendment in ADR 0081.
// Intersecting witnesses include the accepted NPC source consequences in ADR 0082.
// Intersecting witnesses include the accepted fresh Trogr source clarification in ADR 0083.
// Intersecting witnesses include the accepted custom item source clarification in ADR 0084.
// Intersecting witnesses include the accepted initial life source clarification in ADR 0085.
// Intersecting witnesses include the accepted formal Weaver source clarification in ADR 0086.
// Intersecting witnesses include the accepted initial poison source clarification in ADR 0087.
const OBJECT_SEALS = [
  {
    target: 'forms',
    key: 'id',
    id: 'APP-002',
    sha256: '7b7fd633ba5d9fc5ccb6eae526cd2c84cc854079f137bef295404d22da832aa5',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'NET-003',
    sha256: '27a5e6a39ba57e9251bce966000bcb4544705e43f3c979673aa0a3d6d1028e13',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'NET-005',
    sha256: '9d1ee86ab26e523a8cefc94ea040994f6292aa8aad4ea23bf2d86513d95453fa',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'NET-006',
    sha256: '4f06122b59cba4cea86c88b3e70b26b928a461ba665acfd507bae16e05d21341',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'NET-007',
    sha256: 'ac680fe1f94ed78ec7e90192311600c2199aa205f5969c6bb8a2f4bb6a221847',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'NET-027',
    sha256: '15507a623671ecb1046f8945e53167478820724a7aba9629a054d97a6498343b',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'NET-017',
    sha256: 'c4388f0fe56dc28441bac746fb32a85449bbdff99d3392db81dc1b7eba0021d6',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'NET-018',
    sha256: 'c881977adb18e2c77a78e098c22e96a4b0b9023a7924e2325d1bc986d87682aa',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'NET-019',
    sha256: 'eada98fe4c06201a883518c296999f8d6f094ce5e199d501d434b089116e9f95',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'NET-020',
    sha256: '4cf6540b8f4ed6625e3d133719c78f29d7734df06a5c4e55d3d95c204ab2bfc5',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'NET-021',
    sha256: '782851efbb4bc9488de6bb10be66f0ceadcbec51eaf82afa37173508900328c4',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'NET-022',
    sha256: '807613a7879a8ed1cdad0b9ffbd9db638e94cd8945e349430c592fb53f15ac7b',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'PLY-001',
    sha256: '85ab67627d8b1e2f8da1dc1133337673e017e01deab5e70a6fce6578fcd0d412',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'PLY-030',
    sha256: '7222a987b72d24408d4b1a26c61757c650d00aebcefd5b047546e24f86ed2da4',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'GM-019',
    sha256: '954794e345490519d8fc4a72191853101fa785f4a1763c206572f9caf5460b9f',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'GM-020',
    sha256: 'b069e93cbddfdad1d5896c4a0916270da6ad199ce102b84e4b3fc6276c881843',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'GM-021',
    sha256: 'ba0d80537cd6e79c702eb79828c41eac7f96095c72fd88babd42a6fd962c1a7d',
  },
  {
    target: 'journeys',
    key: 'id',
    id: 'J-JOIN-REVIEW',
    sha256: '67a8c2f7e590c27abd1492f5c69272fb26a6d3f8794a6a3a626f8a7b6ddac77e',
  },
  {
    target: 'coverageRequirements',
    key: 'requirementId',
    id: 'REQ-005',
    sha256: 'e9a00b4baf46225ac51eca7b1b3d0ee41711ac4ee2d69f1ad7c4f56a79663b63',
  },
  {
    target: 'coverageRequirements',
    key: 'requirementId',
    id: 'REQ-006',
    sha256: '292b3a0d9a2b08b52a66305fecc9438fd306447add23a91289fc22e85beae4d2',
  },
  {
    target: 'coverageRequirements',
    key: 'requirementId',
    id: 'REQ-010',
    sha256: 'aa11ae310825186e2bbd75596b7c4a96a26ded4a083fc53f14c6261bbb4a1ce8',
  },
  {
    target: 'coverageRequirements',
    key: 'requirementId',
    id: 'REQ-021',
    sha256: 'f12abbd444f59f37c1d58f87aae25cab965542ae354441e418147e814ff3b1d2',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-NET-006',
    sha256: '4d21f8fcaa2efbc654e668a688783495d00182a679723f9b68add4cf1fde1f8f',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-NET-007',
    sha256: '8485439d96fcad2a6a5a1301abc93d82a561c3723dfe91734aed2f57e039b75a',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-NET-027',
    sha256: 'e717d306c78ebecf3dfa07c8d6e808704301c5a69614a69a5bbf67859d7b34d4',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-NET-017',
    sha256: 'c678e8ab9a9467e751b0ced480213d85f8e5601d3e5f14afd30b25257a896e3f',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-NET-018',
    sha256: '67744429103ac3567098a2b2041be043358a9f8589ff898109bd19528f097aad',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-NET-019',
    sha256: 'aa38b9f1b846e31475f8c900f7b6be5f730535cf452a59b86b8146ac3a7821cb',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-NET-020',
    sha256: '61d4bec8448c9f45d1723f11a280bbb92903a018f4c569833b283bd4246c2ed6',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-NET-021',
    sha256: '4b620700e67acb7e0d44405574ecb01906af3e9575edda13812e2b8ecbe1ac79',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-NET-022',
    sha256: '9f308407e443229fa11c4c8804f24788c126a12ba28f636f6d2bb1d0e20a4f48',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-GM-019',
    sha256: '7d76575fdfa57300184a6080031bcaf6b5da62224cc897990fe9fb3f795426dd',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-GM-020',
    sha256: '5e4ac38fcdd6f4abe88dc8c4456db2bf99b8a65b62eede7a84cf5e0cbc9d8a6f',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-REQ-005',
    sha256: '4a95e6fe23aa6c4880c38162cf0992a3c4a3e84aa89b930e9d5e202fe655b730',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-WORKFLOW-UI-CMD-ADMISSION-PLAYER-DECIDE',
    sha256: '69a7266541eca326a9da2be522357f07cc9931cad105c77507fb03db89edab87',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-WORKFLOW-UI-CMD-GM-WEAPON-REQUEST-RESOLVE',
    sha256: '3faa99d04438e713c7c741e923560f9c65c02b70fccfcc00184752bf518aca44',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-WORKFLOW-UI-CMD-ADMISSION-REVIEW-OPEN',
    sha256: 'd071deab540d21e31a48b79e131fe83e78b38ea6fca0e8bbaa1d9587501b9c42',
  },
  {
    target: 'workflowCommands',
    key: 'commandId',
    id: 'UI-CMD-ADMISSION-PLAYER-DECIDE',
    sha256: '112381d5ddb3c56e2570fc79047009b89fdbf769fa8ac09e365646f2ef33a77f',
  },
  {
    target: 'workflowCommands',
    key: 'commandId',
    id: 'UI-CMD-GM-WEAPON-REQUEST-RESOLVE',
    sha256: '187ccf570c43488aff556791508bd9ed67052ab627f2e62b48fa2467837c3124',
  },
  {
    target: 'workflowCommands',
    key: 'commandId',
    id: 'UI-CMD-ADMISSION-REVIEW-OPEN',
    sha256: 'd4602c47191e22da2e88b4c0444ebc2ec202c3abe59fe4306b0ba62b33facb6d',
  },
] as const;
const ROOT_SEALS = [
  {
    key: 'counts',
    sha256: '40e67039ce85632b7afe3d5394d423d8b68431912e46c1d8b9de299557ddfd2d',
  },
  {
    key: 'transitions',
    sha256: 'c5f7af811648103abafdf2e6d7b0421376185d36d01a56a06eb7bc4cb129e404',
  },
] as const;
const MARKDOWN_SECTIONS = [
  {
    prefix: '### APP-002 —',
    sha256: '5340bbbc62f461158e4ed9348fb13f6f5338da86f3a079d19fa5afb49752bbdd',
  },
  {
    prefix: '### NET-003 —',
    sha256: '7de9a93e84067f54cd0bb099d8285634e355d8cafa4016c760a9a0fbdbaeddf1',
  },
  {
    prefix: '### NET-005 —',
    sha256: 'f425a4ac5c7e44487c92e645de93e600e82b1179b3eba681010353377c6308ee',
  },
  {
    prefix: '### NET-006 —',
    sha256: '11f9614d3616cd7f3040ed956d879415b3423bf02ff0c237ce53e32d82b387d1',
  },
  {
    prefix: '### NET-007 —',
    sha256: 'e34ba9d4c9e2ebd20ee8539755d7cab19ba1bdf3e2837d725681a8bf48c18785',
  },
  {
    prefix: '### NET-027 —',
    sha256: '86f9c9d33b7be2259efc325d0162f7a2a58e4181b8163c42d42ec8916801e399',
  },
  {
    prefix: '### NET-017 —',
    sha256: '59f455f361303bde9d15d549058234c1021122128ddfb45fad37f3bfa70c422e',
  },
  {
    prefix: '### NET-018 —',
    sha256: 'd2d436a5677301742c0e8fc17f416622b1ebdd6376493ba8e7a4f705ccacd51f',
  },
  {
    prefix: '### NET-019 —',
    sha256: '6c832e45b0eef825f3156b62f1b9548c959ddfa6c1f91146f0afd0f908671e58',
  },
  {
    prefix: '### NET-020 —',
    sha256: '95af73016ac060f39a1378e35aeb86b1b39864578b0ce4a76295e24d0220bafb',
  },
  {
    prefix: '### NET-021 —',
    sha256: 'd2dc41c3b57cbf38b5ca25fd116bfecf09e002e8eab472cada24d43970a9c812',
  },
  {
    prefix: '### NET-022 —',
    sha256: 'ed94badc6b998b8766c57235ed5fa09f344d9b95a03de6e0ac647f36db5440cc',
  },
  {
    prefix: '### PLY-001 —',
    sha256: '3875b197c9be67b0daafe1334fbdee24df5d07d598e7dd193e3b9ce1fe12ee21',
  },
  {
    prefix: '### PLY-030 —',
    sha256: 'd84a1d2bc1ec6fd9b734b6d0f08202d3300d6dd986977755d16dee51d886ddb5',
  },
  {
    prefix: '### GM-019 —',
    sha256: 'a2a271e36b025a31f9d3116e6178ba2ffbf9d34d119235a755ce49569d9c0cef',
  },
  {
    prefix: '### GM-020 —',
    sha256: '96884eacb9d353fa2a7cb21645271d8e26df7c0e9e0b9de2ed7ecb1e8f8c358e',
  },
  {
    prefix: '### GM-021 —',
    sha256: '56a892c1fce1ba00f4b0bb48c1d41501e49b7a6df912e670f4326e7ebe8e7706',
  },
  {
    prefix: '### J-JOIN-REVIEW —',
    sha256: '413aebb71d6652a693388b6d288e6afc6e399b5b58cbd5d266646defdf2b60d2',
  },
] as const;
const MARKDOWN_LINES = [
  {
    prefix: '| REQ-005 | GM review, campaign copy diff и атомарный AdmissionBatch |',
    sha256: '3838f20ad577e0f72e4371adeb00456696a72905a1ac644081eafb94bf0fa74a',
  },
  {
    prefix: '| REQ-006 | Master-import требует owner/device/seat link |',
    sha256: '1e0b4d483c663acd6e6472e5a06e6a5714379a90f9760d4922ea2277d5d6256d',
  },
  {
    prefix: '| REQ-010 | Первоначальное заявление local player на host до player tab |',
    sha256: '4c2870c77db1e38e5d7000a116f4b5b367e3894da863fba00c24f3ee89ffa5e4',
  },
  {
    prefix: '| REQ-021 | GM inventory give/remove/edit/weapon/story/repair/consumables |',
    sha256: 'ed68cab58adefd8455dd39b77ee53aeb1bcdf165609dded758a096f199c2ba0b',
  },
  {
    prefix: '| QA-FORM-NET-006 | NET-006 |',
    sha256: '5de43e431a4163f23994ba73e23b1b23618d544789c2507252f9205c7d0ac695',
  },
  {
    prefix: '| QA-FORM-NET-007 | NET-007 |',
    sha256: '9a115c1e4eaa4faf9075b3f21c30c017917c50f7638d12724ce5ac8d591f3dd9',
  },
  {
    prefix: '| QA-FORM-NET-027 | NET-027 |',
    sha256: '922da8afc4f76d7e1fc9b536cc6d35b770ad7ea070ad8c5cc65ec29e60fc1114',
  },
  {
    prefix: '| QA-FORM-NET-017 | NET-017 |',
    sha256: '99d83377f5413de7f7268b05e02986b90a90ec3fe243483cf1ce5ce4bedaab8c',
  },
  {
    prefix: '| QA-FORM-NET-018 | NET-018 |',
    sha256: '95ee07a7d0f12d1098a6a8b8470cf7c623c902666116da86949b56e2df4ff2aa',
  },
  {
    prefix: '| QA-FORM-NET-019 | NET-019 |',
    sha256: 'e6fbbfdfc9419e0835afc04c555c70bded5c4a9a94b3c0cc6dceb5838b8553fe',
  },
  {
    prefix: '| QA-FORM-NET-020 | NET-020 |',
    sha256: '6a19f31d74ba5ae10cac4fc58b1df7cf774b432037075c5aec92395de2125bb8',
  },
  {
    prefix: '| QA-FORM-NET-021 | NET-021 |',
    sha256: '59495fdc09223d5c97ea61aa0c073715a273918c49637da9e524da66fa6946b8',
  },
  {
    prefix: '| QA-FORM-NET-022 | NET-022 |',
    sha256: '7ccc489e8c186646b0655dbb0fd2558482ac50d624bf8c73f746c1ecfc13ab63',
  },
  {
    prefix: '| QA-FORM-GM-019 | GM-019 |',
    sha256: 'a8c6fb7e93b4ad6b0043f2cdc3d0d2e7d0f116e4e6a2ae61fbe4ce3b4d349fa5',
  },
  {
    prefix: '| QA-FORM-GM-020 | GM-020 |',
    sha256: '9e0291016ce494cea89d1af36f8b0b3b0a0af8a68f0ac1c4a7edc87a63d3182a',
  },
  {
    prefix: '| QA-REQ-005 | REQ-005 |',
    sha256: '538731120d929cca85fadeb2221afbba0efcd093893aa47183d7261c4b6e1918',
  },
  {
    prefix: '| QA-WORKFLOW-UI-CMD-ADMISSION-PLAYER-DECIDE | UI-CMD-ADMISSION-PLAYER-DECIDE |',
    sha256: '01197f1d10bf4ef96c040a01037e8916284fda5838fdac0a290c49b009891351',
  },
  {
    prefix: '| QA-WORKFLOW-UI-CMD-GM-WEAPON-REQUEST-RESOLVE | UI-CMD-GM-WEAPON-REQUEST-RESOLVE |',
    sha256: 'c1e5af20d7ff2bce9a1f36bc736c526ec991f4017533b7de946956533de94784',
  },
  {
    prefix: '| QA-WORKFLOW-UI-CMD-ADMISSION-REVIEW-OPEN | UI-CMD-ADMISSION-REVIEW-OPEN |',
    sha256: '14309baec02e98922334ec17648a19d5d01c026f715d0b46139d60bc1336e7ab',
  },
  {
    prefix: '| UI-CMD-ADMISSION-PLAYER-DECIDE | Принять либо отклонить полный campaign-copy diff |',
    sha256: 'bd39689ddd1ba14bb306f410eacdf531436c1eb40a75cf6617d72b6d4e9a59e7',
  },
  {
    prefix:
      '| UI-CMD-GM-WEAPON-REQUEST-RESOLVE | Утвердить или типизированно переопределить оружейную заявку |',
    sha256: '8c182da1465df3a7fddd437ca71e2fd2cd97bffcc09551035826c7e425be8a90',
  },
  {
    prefix:
      '| UI-CMD-ADMISSION-REVIEW-OPEN | Открыть отдельные рабочие копии для рассмотрения допуска |',
    sha256: '4c4f37aa9ca977f3f5072f306b8d5d2cf551e0d2e1d68abe1e2384e1875394a5',
  },
] as const;
const WHERE = 'atlas ADR 0071';

function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(object)
        .sort()
        .map((key) => JSON.stringify(key) + ':' + canonical(object[key]))
        .join(',') +
      '}'
    );
  }
  return JSON.stringify(value) ?? '<undefined>';
}
function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
function check(value: string, expected: string, label: string): void {
  if (digest(value) !== expected)
    fail(WHERE, label + ' differs from the approved admission contract');
}

/** Whole objects include authority, fields, draft variants and both local route mirrors. */
export function assertAdr0071Admission(root: JsonObject): void {
  for (const seal of ROOT_SEALS) check(canonical(root[seal.key]), seal.sha256, seal.key);
  for (const seal of OBJECT_SEALS) {
    const container =
      seal.target === 'workflowCommands'
        ? asObject(root['registryCoverage'], WHERE, 'registryCoverage')
        : root;
    const matches = asArray(container[seal.target], WHERE, seal.target)
      .map((value) => asObject(value, WHERE, seal.target))
      .filter((row) => row[seal.key] === seal.id);
    if (matches.length !== 1) fail(WHERE, seal.id + ' must occur exactly once');
    check(canonical(matches[0]), seal.sha256, seal.id);
  }
}

/** Normalize transport line endings only; source punctuation and table escaping remain normative. */
export function assertAdr0071AdmissionMarkdown(input: string): void {
  const markdown = input.replaceAll('\r\n', '\n');
  for (const seal of MARKDOWN_SECTIONS) {
    const start = markdown.indexOf(seal.prefix);
    if (start < 0 || markdown.indexOf(seal.prefix, start + seal.prefix.length) >= 0)
      fail(WHERE, seal.prefix + ' must occur exactly once');
    const end = Math.min(
      ...[
        markdown.indexOf('\n### ', start + seal.prefix.length),
        markdown.indexOf('\n## ', start + seal.prefix.length),
        markdown.length,
      ].filter((value) => value >= 0),
    );
    check(markdown.slice(start, end), seal.sha256, seal.prefix);
  }
  const rows = markdown.split('\n');
  for (const seal of MARKDOWN_LINES) {
    const matches = rows.filter((row) => row.startsWith(seal.prefix));
    if (matches.length !== 1) fail(WHERE, seal.prefix + ' must occur exactly once');
    check(matches[0]!, seal.sha256, seal.prefix);
  }
}
