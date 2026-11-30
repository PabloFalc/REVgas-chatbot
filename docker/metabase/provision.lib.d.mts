export interface CardSettings {
  'graph.dimensions': string[];
  'graph.metrics': string[];
  'scalar.field': string;
  'graph.x_axis.title_text': string;
  'graph.y_axis.title_text': string;
  'stackable.stack_type': string;
  column_settings: Record<string, Record<string, unknown>>;
  [key: string]: unknown;
}

export interface CardDefinition {
  name: string;
  title: string;
  collection: string;
  sqlFile: string;
  display: string;
  settings: CardSettings;
}

export interface DashboardItem {
  card?: string;
  text?: string;
  title?: string;
  col: number;
  row: number;
  sizeX: number;
  sizeY: number;
}

export interface DashboardDefinition {
  name: string;
  collection: string;
  cards: DashboardItem[];
}

export interface ViewColumn {
  id?: string;
  from: string;
  as: string;
  [key: string]: unknown;
}

export interface ViewDefinition {
  columns: ViewColumn[];
  orderBy?: string;
}

export interface ParameterPayload {
  id: string;
  name: string;
  slug: string;
  type: string;
  default?: unknown;
  target?: unknown;
  sectionId?: string;
  [key: string]: unknown;
}

export interface CardPayload<S extends object = Record<string, never>> {
  name: string;
  collection_id: number;
  display: string;
  visualization_settings: S;
  dataset_query: {
    type: 'native';
    database: number;
    native: { query: string; 'template-tags': Record<string, unknown> };
  };
  parameters: ParameterPayload[];
}

export interface DashcardPayload {
  id: number;
  card_id: number | null;
  col: number;
  row: number;
  size_x: number;
  size_y: number;
  parameter_mappings: Array<Record<string, unknown>>;
  visualization_settings: Record<string, unknown>;
}

export interface DashboardPayload {
  name: string;
  collection_id: number;
  parameters: ParameterPayload[];
  dashcards: DashcardPayload[];
}

export interface DatabasePayload {
  name: string;
  engine: string;
  details: Record<string, unknown>;
  is_full_sync: boolean;
  auto_run_queries: boolean;
}

export interface ProvisionConfig {
  url: string;
  apiKey: string | undefined;
  adminEmail: string | undefined;
  adminPassword: string | undefined;
  readerHost: string;
  readerPort: number;
  readerName: string;
  readerUser: string;
  readerPassword: string | undefined;
}

export type Plan = 'create' | 'update' | 'unchanged';

export const COLLECTIONS: string[];
export const TRANSLATIONS: Record<string, Record<string, string>>;
export const VIEWS: Record<string, ViewDefinition>;
export const CARDS: CardDefinition[];
export const DASHBOARDS: DashboardDefinition[];

export function wrapSql(sql: string, view: ViewDefinition): string;
export function textHeight(text: unknown): number;
export function extractTemplateTagNames(sql: string): string[];
export function buildTemplateTags(sql: string): Record<string, Record<string, unknown>>;
export function buildParameters(sql: string): ParameterPayload[];
export function buildCardPayload<S extends object = Record<string, never>>(input: {
  name: string;
  sql: string;
  databaseId: number;
  collectionId: number;
  display?: string;
  visualizationSettings?: S;
}): CardPayload<S>;
export function sameLocale(current: unknown, wanted: unknown): boolean;
export function planCard(existing: unknown, desired: CardPayload<object>): Plan;
export function buildDashboardParameters(): ParameterPayload[];
export function buildDashcardMappings(cardId: number, sql: string): Array<Record<string, unknown>>;
export function buildDashboardPayload(input: {
  name: string;
  collectionId: number;
  cards: Array<{
    cardId?: number;
    sql?: string;
    text?: string;
    title?: string;
    col: number;
    row: number;
    sizeX: number;
    sizeY: number;
  }>;
}): DashboardPayload;
export function planDashboard(existing: unknown, desired: DashboardPayload): Plan;
export function reuseDashcardIds(existing: unknown, desired: DashboardPayload): DashboardPayload;
export function buildDatabasePayload(
  config: Pick<
    ProvisionConfig,
    'readerHost' | 'readerPort' | 'readerName' | 'readerUser' | 'readerPassword'
  >,
): DatabasePayload;
export function planDatabase(
  existing: unknown,
  desired: DatabasePayload,
  forcePassword: boolean,
): Plan;
export function findByName<T extends { name: string }>(items: T[], name: string): T | undefined;
export function loadConfig(env: Record<string, string | undefined>): ProvisionConfig;
export function redact(text: string, secrets: Array<string | undefined>): string;
