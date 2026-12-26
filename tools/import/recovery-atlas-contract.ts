import { createHash } from 'node:crypto';
import { fail } from './lib/fail.js';
import { asArray, asObject, type JsonObject } from './lib/json.js';

/** Exact reviewed Atlas 1.13 objects, authorized by decision 3 in #221 / ADR 0080. */
// Intersecting witnesses include the accepted initial NPC trauma source amendment in ADR 0081.
// Intersecting witnesses include the accepted NPC source consequences in ADR 0082.
// Intersecting witnesses include the accepted fresh Trogr source clarification in ADR 0083.
// Intersecting witnesses include the accepted custom item source clarification in ADR 0084.
// Intersecting witnesses include the accepted initial life source clarification in ADR 0085.
// Intersecting witnesses include the accepted formal Weaver source clarification in ADR 0086.
// Intersecting witnesses include the accepted initial poison source clarification in ADR 0087.
// ADR 0105 refines CMP-010 and its QA mirror. The NET-024 entry stays diagnostic only.
const OBJECT_SEALS = [
  {
    target: 'forms',
    key: 'id',
    id: 'NET-008',
    sha256: 'ec99484348303d30fe77ee18956eb6bfcb35981b8d6d173650123a3391069a21',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'NET-024',
    sha256: '28b0a4054e83ffbecc2195c264eb347008bbc33851c700342bdfc06d70d58467',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'NET-025',
    sha256: '385c396df80458323fc0835378660b48ddf8e2068845d7ecc08c0e68414d5c0d',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'NET-026',
    sha256: 'cf2f334e680ea3c5d0da40f59629f39cf062299f67e44fd197f7800c09950062',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'CMP-010',
    sha256: 'e089f7b66946f818699ea220b303373e34e20b25ea79b49df606a3aa94f40394',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'CMP-015',
    sha256: '08390f08624271bacc08166eaee854abcdaa6559379660144972a2559125cce5',
  },
  {
    target: 'forms',
    key: 'id',
    id: 'GM-001',
    sha256: 'ed471b2a4d012676560ba374f0bc60943794dc5e959f19d8aa51f809e469e0ba',
  },
  {
    target: 'journeys',
    key: 'id',
    id: 'J-RECONNECT',
    sha256: '787331cccdc6d39a8afb749dc9da00257c19e85efdd9ffc76044fda8b8eb57d3',
  },
  {
    target: 'journeys',
    key: 'id',
    id: 'J-MASTER-TRANSFER',
    sha256: '664bd1cbe62f1848298c4b17506e3629e0ce792c6d7028cb91d7ef7a904d571c',
  },
  {
    target: 'journeys',
    key: 'id',
    id: 'J-MASTER-CONFLICT',
    sha256: '409b9c9d7ab7f997c55d809f4b3775f6a1a31f99e149f5be056802a3814fa449',
  },
  {
    target: 'coverageRequirements',
    key: 'requirementId',
    id: 'REQ-031',
    sha256: '8d4603364fd8310cc1d0ce25284c4fcb41304378939edf82cb0fb256308275d8',
  },
  {
    target: 'coverageRequirements',
    key: 'requirementId',
    id: 'REQ-050',
    sha256: '3afa19a07995c17540c03d0a89025a9ff1ca83d331a53840fa4c735c09e0a2fa',
  },
  {
    target: 'coverageRequirements',
    key: 'requirementId',
    id: 'REQ-057',
    sha256: 'ff348257194061ab97b5963049473baa269528848064ecd23a18110d2a7a4880',
  },
  {
    target: 'coverageRequirements',
    key: 'requirementId',
    id: 'REQ-058',
    sha256: 'f222154d7785c4d5fd3ca58273ac6795160828539ebf010f23a8389f9a55614d',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-NET-008',
    sha256: '7c0acdbdd08b92bce1d565745f8ecfc7c0f87b08cc97bd632381329f974782ce',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-NET-024',
    sha256: '68a7bf5dd2dcc3d6d8e86f9fdb2a88edf614af2b6889bdbde33234fb1937f0f5',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-NET-025',
    sha256: 'cfb025cd9dbff0b2382cfda9c60a21b44d6e754729199244e00d0746c21c5d59',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-NET-026',
    sha256: 'ebbfc036eaa0b0111cc1f9ccd601c9a61769addac7d44f3180e31114c7097ac6',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-FORM-CMP-010',
    sha256: '0b031a2fe91d5f095587971e2cd498aa758074001d467491553b63ac830f7cd9',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-REQ-031',
    sha256: '0c76a47c29427861107c5bcc412e5b923acc9710309b7c99841c415c4cd4a4d8',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-REQ-050',
    sha256: '7a6a03b3e418d06a52a756b3ee098c313e6d70c3b6cd2661e594718f8934a75b',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-REQ-057',
    sha256: '213ebd89ee713662d56a7309cc7702a4473996716e4db2a406f80b33968731b1',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-REQ-058',
    sha256: 'a80cedc3a3ff2bf17aa07bee5e9bfa193e740e1852580ca7d3f043886b6441f7',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-WORKFLOW-UI-CMD-MASTER-TRANSFER-UNLOCK',
    sha256: '9fdacb9fd265e9ed048a2b4d0a2773c70c9b3632a1ceca58c76b3f1ef4722637',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-WORKFLOW-UI-CMD-MASTER-TRANSFER-COMMIT',
    sha256: '39aa4a31955f5c902dbeda6b5303cedb1daa797f0814b623c72a361c28966d1e',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-QNA-Q-CAMP-009-ROW-296',
    sha256: '80564233f65b416ff0a39150e0e4ce023aaa070fcdc3fd855f5f171e026eca98',
  },
  {
    target: 'qaScenarios',
    key: 'qaId',
    id: 'QA-WORKFLOW-UI-CMD-MASTER-TRANSFER-CANCEL',
    sha256: '0d33393799401cebb9e15315a9d1592db4958164e529b6e47d3a252d3d632b86',
  },
  {
    target: 'workflowCommands',
    key: 'commandId',
    id: 'UI-CMD-MASTER-TRANSFER-UNLOCK',
    sha256: 'ed92a4f1f9cbd0551ba05b9c21b30ec1a3e6f3f90cb74bc6e656d7acd00ef1ce',
  },
  {
    target: 'workflowCommands',
    key: 'commandId',
    id: 'UI-CMD-MASTER-TRANSFER-COMMIT',
    sha256: '95f89a0f39848fd59692d108f3e5f79c86e6280ffc1f3fbd2485270d2702fa83',
  },
  {
    target: 'workflowCommands',
    key: 'commandId',
    id: 'UI-CMD-MASTER-TRANSFER-CANCEL',
    sha256: 'dfd5aab263b04232c267829844b673807d97cb65f957a7bf667cb13256db0501',
  },
] as const;
const ROOT_SEALS = [
  {
    key: 'counts',
    sha256: '44ed533c5ac2ecae38461e962220c7b55ec1bca6852b46272e2874e2f257459e',
  },
  {
    key: 'transitions',
    sha256: 'b16f80aecae94680c1f0325eef633fad44aaafbb70af1495743abc9fbfd32098',
  },
  {
    // ADR 0092 / #284 changes only the intersecting SENTIENT PATCH witness.
    // ADR0094 / #288 changes only intersecting ENM017 PATCH/NEW-VERSION witnesses.
    key: 'registryCoverage',
    sha256: 'ccc8f5051ef4f312f080c119c21ad309c87a4a48935393d3f0bec8ebf81f25df',
  },
] as const;
const MARKDOWN_SECTIONS = [
  {
    prefix: '### NET-008 —',
    sha256: '5b8a606652f290b792ce7ec9158dff0a0d9320221fc61b57b9a5f3495257f159',
  },
  {
    prefix: '### NET-024 —',
    sha256: '7278c9c05bbb7df8c0819471134a4f2ecd2783b11dac1de261727db2b6db0ab4',
  },
  {
    prefix: '### NET-025 —',
    sha256: '57e14c614d9d9eec13f65562e485a3fb610ad00d347ee5ecaed4480bf444315d',
  },
  {
    prefix: '### NET-026 —',
    sha256: '10b95bdc7182cafcdb5a60135f2cc7be5f98417a53aa7b04376621ad5c695d04',
  },
  {
    prefix: '### CMP-010 —',
    sha256: 'ed0ad1d57387acb68fa522db73e2308d8add64e9123c8e91ecd6cdde7704d876',
  },
  {
    prefix: '### CMP-015 —',
    sha256: '08d62f3540e0acb3217fb36ed3620aee9e67d328ad646b98b9110ea8189c3222',
  },
  {
    prefix: '### GM-001 —',
    sha256: '8fc629e94fddecafd79dc89a2e5d9fa41b91ce100e11deed4c25c07e61041724',
  },
  {
    prefix: '### J-RECONNECT —',
    sha256: 'aef14fda407c1fb09dd0952cb81719b0474470d1cf7d973ffdf5b8bd86bf46eb',
  },
  {
    prefix: '### J-MASTER-TRANSFER —',
    sha256: 'f8c3f7d5a2f7967aa06fccbff649b93163d002475061fc123eac20abb573ab3f',
  },
  {
    prefix: '### J-MASTER-CONFLICT —',
    sha256: 'e628b2c3f8bfdb543c5208b41b13165c6bdf476e4a646b0ed53c8a9d1980d70f',
  },
] as const;
const MARKDOWN_LINES = [
  {
    prefix: '| REQ-031 |',
    sha256: 'e1bea2b9e2fe2aaa5a93bef7956cd9cbb0b382176da7e727d576b59d774edb81',
  },
  {
    prefix: '| REQ-050 |',
    sha256: '59bd5c14ad0e4b932689a059a739f1c2955fa8b20971eb5adfb96e6d86988129',
  },
  {
    prefix: '| REQ-057 |',
    sha256: 'e45ce1b27798f77ca8e415e035fc9e64aa11407646fe9ccbcc0357f10be7e097',
  },
  {
    prefix: '| REQ-058 |',
    sha256: '0291c7b5d4267920e8deb502a6af4fcab6f10f06bc63099512572968a0388a05',
  },
  {
    prefix: '| QA-FORM-NET-008 |',
    sha256: 'f22cc381db744d82e4d7f2b2915ac1cb0a55574c535b6daa494359f8b61dffde',
  },
  {
    prefix: '| QA-FORM-NET-024 |',
    sha256: '16647b5e38ca1ec423e8ec86c3bcbd2f79ab163bf2085ffe1c95afa0695f91bb',
  },
  {
    prefix: '| QA-FORM-NET-025 |',
    sha256: 'c4992fd1e99853f36b89e2f804ee4b0fe09f5e3cb95e0caf7b537bbfc7d924cb',
  },
  {
    prefix: '| QA-FORM-NET-026 |',
    sha256: '5516cc56bafdd49f43f056d292fcd67c2451a7f3ef385e5fafacd19784b31feb',
  },
  {
    prefix: '| QA-FORM-CMP-010 |',
    sha256: '35b46470c25355f54cdd291eb05a1946ea4afb887ddc65240f86872341076ba2',
  },
  {
    prefix: '| QA-REQ-031 |',
    sha256: 'c222ed093cc6d7e76711a781be6f36997ab0a734098773734a4030c232bf591b',
  },
  {
    prefix: '| QA-REQ-050 |',
    sha256: '073fec9fc3db97fcc1f2b17da57af77ad6b4878d8e04056bba7e6067bf4f538b',
  },
  {
    prefix: '| QA-REQ-057 |',
    sha256: '53c0f579423b8dc385525125ec49e57d170bc9d2b46690fd5ab989942f1cf012',
  },
  {
    prefix: '| QA-REQ-058 |',
    sha256: '076065ad09e7e687d47852693407abc24908be496954e8a2aa417af0f4619d9c',
  },
  {
    prefix: '| QA-WORKFLOW-UI-CMD-MASTER-TRANSFER-UNLOCK |',
    sha256: '3f48aff5c61c7414db44010b04237e8ccf879d81ad6eb6b15bbecba15752b56e',
  },
  {
    prefix: '| QA-WORKFLOW-UI-CMD-MASTER-TRANSFER-COMMIT |',
    sha256: '99762fbcb8f10fdc4f7ff52ebbb53e568f903bcd894a62cabaac82417410cdb7',
  },
  {
    prefix: '| QA-QNA-Q-CAMP-009-ROW-296 |',
    sha256: '45716c3bb0ba3826c6467d766d9c3c6783ce8408879464a7be57fcc9692c36f1',
  },
  {
    prefix: '| QA-WORKFLOW-UI-CMD-MASTER-TRANSFER-CANCEL |',
    sha256: 'b3591f1ae2e071dc1014cb66a79dc446f3c16690d1c13f1fb82a8ac8b9f42e93',
  },
  {
    prefix: '| UI-CMD-MASTER-TRANSFER-UNLOCK | Разблокировать передачу мастера |',
    sha256: '4fad6b631e54c8ac963a6dccb922f947a25750ae74af3d5e3b33561a7d5062a0',
  },
  {
    prefix: '| UI-CMD-MASTER-TRANSFER-COMMIT | Передать полномочия одному преемнику |',
    sha256: 'ce6a149cfc932492389db51fc814f56e8717405eac6ea73cf84c09faef8531f6',
  },
  {
    prefix: '| UI-CMD-MASTER-TRANSFER-CANCEL | Отменить передачу до общего commit |',
    sha256: '3fb7b73de58888682ad999e286f0bf1f6652882d14b65a5121462cd7e38479c7',
  },
] as const;
const WHERE = 'atlas ADR 0080';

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
    fail(WHERE, label + ' differs from the approved frozen master-recovery source contract');
}

/** Whole objects include authority, fields, draft variants and both local route mirrors. */
export function assertAdr0080Recovery(root: JsonObject): void {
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
export function assertAdr0080RecoveryMarkdown(input: string): void {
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
