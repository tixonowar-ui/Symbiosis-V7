import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import {
  admissionFullCopyDiffValue,
  importedFullCopyDiffValue,
} from '@shared/campaign-admission-proposal.js';
import { admissionMechanicalChanges } from '@shared/campaign-admission-sheet.js';
import source from '../../../../tests/fixtures/campaign-lobby-owner.json';
import { AdmissionDiff } from './admission-fields.js';

const publication = source.admissionSource;
const original = admissionFullCopyDiffValue(publication.fullCampaignCopyDiffs[0]);

// Vary the captured proposal to exercise the presentation of host-provided values.
// The first two bolt stacks have identical names and quality but distinct review IDs.
function changedProposal() {
  const { beforeSheet, afterSheet } = original;
  const second = afterSheet.skills.entries[1]!;
  const retained = { ...second, bonus: second.bonus - 1, slotCost: second.slotCost - 1 };
  const entries = [...afterSheet.inventoryReview.entries];
  entries.splice(2, 1);
  entries[2] = { ...entries[2]!, quantity: entries[2]!.quantity - 1 };
  const hp = afterSheet.runtime.maxHp - 1;
  const changed = {
    ...afterSheet,
    inventoryReview: { ...afterSheet.inventoryReview, entries },
    skills: {
      ...afterSheet.skills,
      entries: [retained],
      usedSlots: retained.slotCost,
      remainingSlots: afterSheet.skills.maxSlots - retained.slotCost,
    },
    runtime: { ...afterSheet.runtime, currentHp: hp, maxHp: hp },
  };
  return admissionFullCopyDiffValue({
    ...original,
    afterSheet: changed,
    changes: admissionMechanicalChanges(beforeSheet, changed),
  });
}

describe('NET-027 public changes', () => {
  it.each(['DEVICE_REQUEST', 'MASTER_IMPORT'])(
    'pairs the surviving skill and stack after earlier entries are removed for %s',
    (origin) => {
      const proposal = changedProposal();
      const diff =
        origin === 'DEVICE_REQUEST'
          ? proposal
          : importedFullCopyDiffValue({ ...proposal, reviewCopyIdOrNull: null });
      const root = document.createElement('div');
      root.innerHTML = renderToStaticMarkup(
        <AdmissionDiff diff={diff} items={publication.itemLabels} groups={[]} />,
      );
      const table = root.querySelector('table[aria-label="Что изменилось"]')!;
      const cells = (label: string) => {
        const rows = [...table.querySelectorAll('tbody tr')].filter(
          (row) => row.querySelector('th[scope="row"]')?.textContent === label,
        );
        expect(rows, label).toHaveLength(1);
        return [...rows[0]!.querySelectorAll('td')].map((cell) => cell.textContent);
      };
      expect(cells('Навык · Рукопашный бой · Удалено')[0]).toBe('Бонус +5, слотов 5');
      expect(cells('Навык · Борьба')).toEqual(['Бонус +5, слотов 5', 'Бонус +4, слотов 4']);
      expect(cells('Предмет · Арбалетный болт · Удалено')[0]).toContain('× 20');
      expect(cells('Предмет · Арбалетный болт')).toEqual([
        expect.stringContaining('× 3'),
        expect.stringContaining('× 2'),
      ]);
      expect(table.textContent).not.toContain('Любой заявленный стартовый предмет');
      // The weapon acquired a decision receipt but its public profile did not change.
      expect(table.textContent).not.toContain('Лёгкий арбалет');
      const sheets = root.querySelectorAll('section[aria-label="Полный лист персонажа"]');
      expect(sheets).toHaveLength(2);
      for (const sheet of sheets) expect(sheet.textContent).toContain('Лёгкий арбалет');
      expect(cells('Текущие ОЗ')).toEqual(['100', '99']);
      expect(cells('Максимум ОЗ')).toEqual(['100', '99']);
      for (const id of [
        proposal.sourceUuid,
        proposal.sourceSnapshotChecksum,
        proposal.reviewCopyIdOrNull,
        proposal.campaignCharacterIdOrNull,
        ...diff.beforeSheet.skills.entries.map((s) => s.skillKey),
        ...[diff.beforeSheet, diff.afterSheet].flatMap((sheet) =>
          sheet.inventoryReview.entries.flatMap((item) => [
            item.reviewItemId,
            item.sourceEntryIdOrNull,
            item.weaponDecisionReceiptIdOrNull,
            item.item.kind === 'CATALOG' ? item.item.itemTypeId : null,
          ]),
        ),
      ])
        if (id !== null) expect(root.innerHTML).not.toContain(id);
    },
  );
  it('rejects a stale change list before showing either sheet', () => {
    const changed = { ...changedProposal(), changes: original.changes };
    expect(() =>
      renderToStaticMarkup(
        <AdmissionDiff diff={changed} items={publication.itemLabels} groups={[]} />,
      ),
    ).toThrow();
  });
});
