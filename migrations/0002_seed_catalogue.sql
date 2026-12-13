INSERT INTO categories (name, slug) VALUES
  ('Literatura brasileira', 'literatura-brasileira'),
  ('Mistério', 'misterio'),
  ('Romance', 'romance'),
  ('Infantil', 'infantil'),
  ('Realismo mágico', 'realismo-magico'),
  ('Sátira', 'satira'),
  ('Naturalismo', 'naturalismo');

INSERT INTO books
  (id, title, author, publisher, publication_year, description, price, book_condition, category_id, cover_image, availability, featured, created_at)
VALUES
  ('LV-001', 'Dom Casmurro', 'Machado de Assis', 'Companhia das Letras', 1997, 'A inquietante narrativa de Bentinho sobre ciúme, memória e a ambiguidade de Capitu.', 34.90, 'Bom', (SELECT id FROM categories WHERE slug='literatura-brasileira'), '', 'available', 1, '2026-10-08T12:00:00Z'),
  ('LV-002', 'A Hora da Estrela', 'Clarice Lispector', 'Rocco', 1989, 'Macabéa deixa o Nordeste e tenta sobreviver anonimamente no Rio de Janeiro.', 42.00, 'Excelente', (SELECT id FROM categories WHERE slug='literatura-brasileira'), '', 'available', 1, '2026-11-12T12:00:00Z'),
  ('LV-003', 'O Nome da Rosa', 'Umberto Eco', 'Record', 1994, 'Um mosteiro medieval guarda segredos ligados a uma série de mortes misteriosas.', 49.90, 'Bom', (SELECT id FROM categories WHERE slug='misterio'), '', 'available', 0, '2026-09-20T12:00:00Z'),
  ('LV-004', 'Ensaio sobre a Cegueira', 'José Saramago', 'Companhia das Letras', 1995, 'Uma epidemia de cegueira revela os limites e a possibilidade da convivência humana.', 29.90, 'Regular', (SELECT id FROM categories WHERE slug='romance'), '', 'available', 1, '2026-12-01T12:00:00Z'),
  ('LV-005', 'O Pequeno Príncipe', 'Antoine de Saint-Exupéry', 'Agir', 2002, 'Um pequeno viajante fala sobre amizade, responsabilidade e o essencial.', 38.50, 'Bom', (SELECT id FROM categories WHERE slug='infantil'), '', 'available', 0, '2026-08-15T12:00:00Z'),
  ('LV-006', 'Memórias Póstumas de Brás Cubas', 'Machado de Assis', 'Penguin Companhia', 2012, 'Um defunto autor apresenta sua vida com ironia e liberdade narrativa.', 44.90, 'Excelente', (SELECT id FROM categories WHERE slug='literatura-brasileira'), '', 'available', 0, '2026-11-24T12:00:00Z'),
  ('LV-007', 'Cem Anos de Solidão', 'Gabriel García Márquez', 'Record', 1990, 'A saga da família Buendía atravessa gerações em Macondo.', 52.00, 'Bom', (SELECT id FROM categories WHERE slug='realismo-magico'), '', 'sold', 0, '2026-07-10T12:00:00Z'),
  ('LV-008', 'A Revolução dos Bichos', 'George Orwell', 'Companhia das Letras', 2007, 'Uma fazenda dirigida por animais torna-se uma alegoria sobre poder e propaganda.', 27.90, 'Excelente', (SELECT id FROM categories WHERE slug='satira'), '', 'available', 0, '2026-10-29T12:00:00Z'),
  ('LV-009', 'O Cortiço', 'Aluísio Azevedo', 'Martin Claret', 2001, 'Retrato urbano das relações sociais em uma habitação coletiva carioca.', 24.90, 'Bom', (SELECT id FROM categories WHERE slug='naturalismo'), '', 'available', 0, '2026-06-18T12:00:00Z'),
  ('LV-010', 'Persuasão', 'Jane Austen', 'Penguin Companhia', 2011, 'Anos depois, Anne Elliot reencontra o amor e a oportunidade de uma nova escolha.', 39.90, 'Excelente', (SELECT id FROM categories WHERE slug='romance'), '', 'available', 1, '2026-12-05T12:00:00Z');
