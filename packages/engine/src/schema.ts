/** A field's class determines its merge policy. */
export type FieldClass =
  | { readonly kind: "event" }
  | { readonly kind: "attribute" }
  | StateClass
  | { readonly kind: "amendment" };

export type StateClass = {
  readonly kind: "state";
  /** Irreversible; once recorded, dominates regardless of clock or arrival order, in this array's precedence order. */
  readonly absorbing: readonly string[];
  /** Merge as an LWW register. */
  readonly reversible: readonly string[];
};

export type EntityDef = {
  readonly fields: Readonly<Record<string, FieldClass>>;
  /** A property of the entity, not a field — duplicate detection compares these keys between two entities. */
  readonly identity?: { readonly candidateKeys: readonly string[] };
};

export type Schema = { readonly entities: Readonly<Record<string, EntityDef>> };

export function fieldClassOf(schema: Schema, kind: string, field: string): FieldClass | undefined {
  return schema.entities[kind]?.fields[field];
}

export function identityOf(schema: Schema, kind: string): readonly string[] | undefined {
  return schema.entities[kind]?.identity?.candidateKeys;
}
