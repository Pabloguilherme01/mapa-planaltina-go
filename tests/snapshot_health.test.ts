import { describe, expect, it } from 'vitest';
import { assessPublishedSnapshot } from '../scripts/snapshot-health.ts';
import { censusPoints, CNEFE_SOURCE, isCensusPoint } from '../src/utils/censusCatalog.ts';
import cnefeSnapshot from '../data/cnefe-2022-planaltina.json';

const NOW = new Date('2026-10-19T15:00:00.000Z');
const real = (retrievedAt: string) => ({
  id: 'cnes-0112666',
  isDemo: false,
  lat: -15.4542,
  lng: -47.6029,
  provenanceMeta: {
    provenance: 'verified_open_data',
    verificationStatus: 'verified',
    retrievedAt,
  },
});
const payload = (retrievedAt: string, mode: 'live' | 'snapshot_fallback' = 'live') => ({
  success: true,
  data: [real(retrievedAt), { id: 'demo-1', isDemo: true }],
  meta: {
    ibgeCode: '5217609',
    realCount: 1,
    demoCount: 1,
    realSourceMode: mode,
    censusCount: undefined as number | undefined,
  },
});

describe('vigia do catálogo público', () => {
  it('aceita coleta recente com contagens coerentes', () => {
    const result = assessPublishedSnapshot(payload('2026-10-18T15:00:00.000Z'), NOW);
    expect(result.status).toBe('healthy');
    expect(result.realCount).toBe(1);
    expect(result.oldestAgeDays).toBe(1);
    expect(result.sourceMode).toBe('live');
  });

  it('detecta dados antigos mesmo com fallback legítimo', () => {
    const result = assessPublishedSnapshot(
      payload('2026-09-01T15:00:00.000Z', 'snapshot_fallback'),
      NOW
    );
    expect(result.status).toBe('stale');
    expect(result.oldestAgeDays).toBe(48);
    expect(result.sourceMode).toBe('snapshot_fallback');
  });

  it('considera a coleta mais antiga, sem contar DEMO', () => {
    const value = payload('2026-10-18T15:00:00.000Z');
    value.data.push(real('2026-09-01T15:00:00.000Z'));
    value.data[2].id = 'cnes-2';
    value.meta.realCount = 2;
    const result = assessPublishedSnapshot(value, NOW);
    expect(result.oldestAgeDays).toBe(48);
    expect(result.realCount).toBe(2);
  });

  it('permite limitar a tolerância para idade dos dados', () => {
    expect(
      assessPublishedSnapshot(payload('2026-10-10T15:00:00.000Z'), NOW, 7).status
    ).toBe('stale');
  });


  it('aceita estabelecimento CNEFE 2022 sem envelhecer a coleta verificada', () => {
    const value = payload('2026-10-18T15:00:00.000Z');
    const [census] = censusPoints({
      municipality: '5217609',
      year: 2022,
      retrievedAt: '2026-09-01T15:00:00.000Z',
      rows: [[
        'cnefe-2022-123-abcdef012345',
        'Escola de exemplo',
        '4',
        -15.4542,
        -47.6029,
        'Rua de exemplo, 1',
        'BAIRRO EXEMPLO',
      ]],
    });
    expect(isCensusPoint(census)).toBe(true);
    value.data.push(census as (typeof value.data)[number]);
    value.meta.realCount = 2;
    value.meta.censusCount = 1;
    const result = assessPublishedSnapshot(value, NOW);
    expect(result.status).toBe('healthy');
    expect(result.realCount).toBe(2);
    expect(result.oldestAgeDays).toBe(1);
    expect(result.sourceMode).toBe('live');
  });

  it('aceita o lote CNEFE municipal e conta contra censusCount', () => {
    const now = new Date('2026-12-01T12:00:00.000Z');
    const points = censusPoints(cnefeSnapshot);
    const value = payload('2026-11-29T18:01:42.804Z', 'snapshot_fallback');
    value.data.push(...points as (typeof value.data)[number][]);
    value.meta.realCount = 1 + points.length;
    value.meta.censusCount = points.length;
    const result = assessPublishedSnapshot(value, now);
    expect(points).toHaveLength(4353);
    expect(points.every(isCensusPoint)).toBe(true);
    expect(result).toMatchObject({
      status: 'healthy',
      realCount: 4354,
      oldestAgeDays: 1,
      sourceMode: 'snapshot_fallback',
    });
  });

  it('rejeita censo divergente e oficial pendente que não é CNEFE', () => {
    const [census] = censusPoints({
      municipality: '5217609',
      year: 2022,
      retrievedAt: '2026-10-01T15:00:00.000Z',
      rows: [[
        'cnefe-2022-123-abcdef012345',
        'Escola de exemplo',
        '4',
        -15.4542,
        -47.6029,
        'Rua de exemplo, 1',
        'BAIRRO EXEMPLO',
      ]],
    });
    const mismatched = payload('2026-10-18T15:00:00.000Z');
    mismatched.data.push(census as (typeof mismatched.data)[number]);
    mismatched.meta.realCount = 2;
    mismatched.meta.censusCount = 0;
    expect(() => assessPublishedSnapshot(mismatched, NOW)).toThrow(/Contagens/);

    const undeclared = payload('2026-10-18T15:00:00.000Z');
    undeclared.data.push(census as (typeof undeclared.data)[number]);
    undeclared.meta.realCount = 2;
    expect(() => assessPublishedSnapshot(undeclared, NOW)).toThrow(/Contagens/);

    const staleDate = payload('2026-10-18T15:00:00.000Z');
    staleDate.data.push({
      ...census,
      provenanceMeta: { ...census.provenanceMeta, retrievedAt: '2026-02-30T00:00:00.000Z' },
    } as (typeof staleDate.data)[number]);
    staleDate.meta.realCount = 2;
    staleDate.meta.censusCount = 1;
    expect(() => assessPublishedSnapshot(staleDate, NOW)).toThrow(/data válida/);

    const impostor = payload('2026-10-18T15:00:00.000Z');
    impostor.data.push({
      ...real('2026-10-18T15:00:00.000Z'),
      id: 'cnes-pendente',
      provenanceMeta: {
        provenance: 'official',
        verificationStatus: 'pending',
        retrievedAt: '2026-10-18T15:00:00.000Z',
        sourceUrl: CNEFE_SOURCE,
      },
    } as (typeof impostor.data)[number]);
    impostor.meta.realCount = 2;
    impostor.meta.censusCount = 1;
    expect(() => assessPublishedSnapshot(impostor, NOW)).toThrow(/classificação de procedência/);
  });

  it('aceita ponto OSM comunitário sem promover a verificado e mantém idade da coleta oficial', () => {
    const value = payload('2026-10-18T15:00:00.000Z');
    value.data.push({
      ...real('2026-10-17T15:00:00.000Z'),
      id: 'osm-node-42',
      provenanceMeta: {
        provenance: 'community',
        verificationStatus: 'unverified',
        retrievedAt: '2026-10-17T15:00:00.000Z',
        sourceUrl: 'https://www.openstreetmap.org/node/42',
      },
    } as (typeof value.data)[number]);
    value.meta.realCount = 2;
    const result = assessPublishedSnapshot(value, NOW);
    expect(result.status).toBe('healthy');
    expect(result.realCount).toBe(2);
    expect(result.oldestAgeDays).toBe(1);
  });

  it.each([
    ['sem latitude', { lat: undefined }],
    ['coordenadas nulas', { lat: 0, lng: 0 }],
    ['fora da malha municipal', { lat: -23.5505, lng: -46.6333 }],
    ['longitude não finita', { lng: Number.NaN }],
  ])('rejeita ponto real %s no catálogo publicado', (_label, coordinates) => {
    const value = payload('2026-10-18T15:00:00.000Z');
    Object.assign(value.data[0], coordinates);
    expect(() => assessPublishedSnapshot(value, NOW)).toThrow(/coordenadas|malha municipal/);
  });

  it.each([
    ['município incorreto', { ...payload('2026-10-18T15:00:00.000Z'), meta: { ...payload('2026-10-18T15:00:00.000Z').meta, ibgeCode: '5300108' } }],
    ['nenhum ponto real', { ...payload('2026-10-18T15:00:00.000Z'), data: [], meta: { ...payload('2026-10-18T15:00:00.000Z').meta, realCount: 0, demoCount: 0 } }],
    ['identidades inconsistentes', { ...payload('2026-10-18T15:00:00.000Z'), meta: { ...payload('2026-10-18T15:00:00.000Z').meta, realCount: 50 } }],
    ['data futura', payload('2026-10-20T15:00:00.000Z')],
    ['data inválida', payload('2026-02-30T00:00:00.000Z')],
    ['proveniência ausente', { ...payload('2026-10-18T15:00:00.000Z'), data: [{ id: 'a', isDemo: false }, { id: 'demo-1', isDemo: true }] }],
  ])('rejeita %s', (_label, value) => {
    expect(() => assessPublishedSnapshot(value, NOW)).toThrow();
  });
});
