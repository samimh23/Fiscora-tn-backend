import { displayDate, displayDateTime, displayPeriod } from './date-format';

describe('assistant dates', () => {
  it('writes ISO days the Tunisian way', () => {
    expect(displayDate('2026-11-25')).toBe('25/11/2026');
    expect(displayDate('2026-11-25T00:00:00.000Z')).toBe('25/11/2026');
    expect(displayDate(new Date('2026-03-01T00:00:00Z'))).toBe('01/03/2026');
  });

  it('keeps other text and falls back when empty', () => {
    expect(displayDate('25/11/2026')).toBe('25/11/2026');
    expect(displayDate('fin novembre')).toBe('fin novembre');
    expect(displayDate(null, 'non renseignée')).toBe('non renseignée');
    expect(displayDate('  ', 'non renseignée')).toBe('non renseignée');
  });

  it('shows moments in Tunis time, even across midnight UTC', () => {
    expect(displayDateTime('2026-12-10T21:30:00.000Z')).toBe(
      '10/12/2026 22:30',
    );
    expect(displayDateTime('2026-12-31T23:30:00Z')).toBe('01/01/2027 00:30');
    expect(displayDateTime(new Date('2026-06-01T08:05:00Z'))).toBe(
      '01/06/2026 09:05',
    );
    expect(displayDateTime(undefined)).toBe('?');
  });

  it('writes filing periods as month/year', () => {
    expect(displayPeriod(2026, 11, '-')).toBe('11/2026');
    expect(displayPeriod(2026, 3, '-')).toBe('03/2026');
    expect(displayPeriod(2026, null, '-')).toBe('2026');
    expect(displayPeriod(null, 4, 'non renseignée')).toBe('non renseignée');
  });
});
