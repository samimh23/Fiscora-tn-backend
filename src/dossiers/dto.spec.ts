import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  normalizeTeifIdentifier,
  teifIdentifierType,
} from '../business-invoices/teif';
import { CreateDossierDto } from './dto';

async function taxIdentifierErrors(taxIdentifier: string) {
  const dto = plainToInstance(CreateDossierDto, {
    legalName: 'SAFRAN CONSEIL SARL',
    taxIdentifier,
  });
  return (await validate(dto)).filter(
    (error) => error.property === 'taxIdentifier',
  );
}

describe('CreateDossierDto taxIdentifier', () => {
  it.each([
    '1234567A/A/M/000',
    '1234567 A / A / M / 000',
    '1234567AAM000',
    '1234567/A/A/M/000',
  ])(
    'accepts the full matricule fiscal %s, which TEIF also accepts',
    async (value) => {
      expect(await taxIdentifierErrors(value)).toHaveLength(0);
      expect(teifIdentifierType(normalizeTeifIdentifier(value))).toBe('I-01');
    },
  );

  it.each(['1234567/A/M/000', '1234567AM000'])(
    'still accepts the short form %s of existing dossiers',
    async (value) => {
      expect(await taxIdentifierErrors(value)).toHaveLength(0);
    },
  );

  it.each(['123456/A/M/000', '1234567/A/M/00', 'ABCDEFG/A/M/000', '1234567'])(
    'rejects %s',
    async (value) => {
      expect(await taxIdentifierErrors(value)).toHaveLength(1);
    },
  );
});
