import test from 'node:test';
import assert from 'node:assert/strict';
import { initials, linkify, esc, norm, fileSize, fileExt } from '../public/js/utils.js';

test('iniciais seguem o padrão do design', () => {
  assert.equal(initials('Equipe Comercial'), 'EC');
  assert.equal(initials('Produção • Turno A'), 'PA');
  assert.equal(initials('Manutenção'), 'MN');
  assert.equal(initials('Alex Santos'), 'AS');
  assert.equal(initials(''), '?');
});

test('texto é escapado e links viram âncoras seguras', () => {
  assert.equal(esc('<script>"x"</script>'), '&lt;script&gt;&quot;x&quot;&lt;/script&gt;');
  const html = linkify('Veja https://ruvolo.com/a?b=1&c=2. <b>ok</b>');
  assert.match(html, /<a href="https:\/\/ruvolo\.com\/a\?b=1&amp;c=2" target="_blank" rel="noopener noreferrer">/);
  assert.match(html, /\. &lt;b&gt;ok&lt;\/b&gt;$/);
  assert.doesNotMatch(linkify('javascript:alert(1)'), /<a /);
});

test('busca ignora acentos e maiúsculas', () => {
  assert.equal(norm('Produção'), 'producao');
});

test('tamanho e extensão de arquivos', () => {
  assert.equal(fileSize(500), '500 B');
  assert.equal(fileSize(2.4 * 1024 * 1024), '2,4 MB');
  assert.equal(fileExt('Proposta_vFinal.pdf'), 'PDF');
});
