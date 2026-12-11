import { describe, expect, it, vi } from 'vitest';

// Perfil del negocio con payloads maliciosos: los reportes los interpolan en HTML.
vi.mock('./businessProfile', () => ({
  getBusinessProfile: () => ({
    businessName: '<img src=x onerror=alert(1)>',
    rif: 'J-123"><script>alert(2)</script>',
    phone: '<b>000</b>',
    address: "'><iframe src=javascript:alert(3)>"
  })
}));

import { getReportHeaderHtml, getReportFooterHtml } from './reportUtils';

describe('getReportHeaderHtml', () => {
  it('escapa los datos del negocio', () => {
    const html = getReportHeaderHtml();
    expect(html).not.toContain('<img src=x');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<iframe');
    expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
  });

  it('escapa el título y el subtítulo', () => {
    const html = getReportHeaderHtml('<script>titulo</script>', '<img src=x onerror=alert(4)>');
    expect(html).not.toContain('<script>titulo</script>');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&lt;script&gt;titulo&lt;/script&gt;');
    expect(html).toContain('&lt;img src=x onerror=alert(4)&gt;');
  });
});

describe('getReportFooterHtml', () => {
  it('escapa el texto adicional', () => {
    const html = getReportFooterHtml('<script>pie</script>');
    expect(html).not.toContain('<script>pie</script>');
    expect(html).toContain('&lt;script&gt;pie&lt;/script&gt;');
  });
});
