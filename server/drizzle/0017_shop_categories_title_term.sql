INSERT INTO `terms` (`key`, `group_name`, `value`, `default_value`) VALUES ('shop.categories_title', '购物', '商品分类', '商品分类') ON CONFLICT(`key`) DO NOTHING;
