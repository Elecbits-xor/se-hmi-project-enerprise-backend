export { materialCategoriesRoutes } from './material-categories.routes.js';
export { registerMaterialCategoriesDocs } from './material-categories.docs.js';
export { materialCategoryCodeOf } from './material-category-of.js';
// The TYPE only. The seed data behind it is read from `data/` at seed time and must not be
// pulled into the server's import graph: a value re-export here would evaluate that module and
// open the file on boot, which `data/` not being in the image makes fatal. The seed imports
// `material-categories.defaults.js` directly.
export type { SharedMaterialCategory } from './material-categories.defaults.js';
export type {
  MaterialCategory,
  MaterialCategoryList,
} from './material-categories.types.js';
