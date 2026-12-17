-- Agent storefront theme: 5 fixed themes (blackgold/starry/jelly/mono/macaron), agent switches in backend, only affects their own store
ALTER TABLE agents ADD COLUMN brand_theme TEXT NOT NULL DEFAULT 'blackgold';
