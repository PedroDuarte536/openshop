/// <reference types="astro/client" />
declare namespace App { interface Locals {
  page: import("./lib/data.ts").PageData;
  /** Drawn without the theme and addons' blocks, because with them it failed. */
  safe?: boolean;
  /** How many widgets the theme has put on this page so far. */
  widgets?: number;
} }
