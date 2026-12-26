export const typeDefs = /* GraphQL */ `
  """
  One row of the audit log: something the admin did or tried, or something that was done to the admin's sessions. The log is append-only
  and is only read here.
  """
  type AuditEvent {
    """
    The row's number: the log's order, newest highest.
    """
    id: ID!

    """
    ISO 8601, UTC.
    """
    occurredAt: String!

    """
    What happened, one of auditActions.
    """
    action: String!

    """
    What the row is about: admin, secret, server, session_family. Null when it is about nothing in particular.
    """
    entityType: String
    entityId: String

    """
    Where the request came from, as the writer saw it. Null when the writer had none (a script).
    """
    ip: String
    userAgent: String

    """
    Facts about the event, as stored: counts, reasons, an address. Never a secret, a token or a hash.
    """
    detail: JSONObject!
  }

  """
  One page of the log and how many rows match in all.
  """
  type AuditEventPage {
    items: [AuditEvent!]!
    total: Int!
  }

  """
  What auditEvents keeps. Every field is optional and a blank text is as absent as null. actions: one or more of auditActions, any
  other is BAD_USER_INPUT, none is every action. entityType (up to 64 characters) and entityId (up to 128) match exactly. from and to
  are YYYY-MM-DD dates in UTC, both days included; from after to is BAD_USER_INPUT.

  The rest are the filters of the table's columns, which apply with those above: action, about and ip match anywhere in the value,
  ignoring case (% and _ match themselves), about in the entity's type, a space and its id; occurredAt is a range of days.
  """
  input AuditEventFilter {
    actions: [String!]
    entityType: String
    entityId: String
    from: String
    to: String
    action: String
    about: String
    ip: String
    occurredAt: DayRange
  }

  """
  What the audit log can be sorted by. ENTITY is the entity's type and then its id, both compared case-insensitively; IP is the order
  of the addresses. A row with no value comes last in either direction.
  """
  enum AuditEventSortField {
    OCCURRED_AT
    ACTION
    ENTITY
    IP
  }

  input AuditEventSort {
    field: AuditEventSortField!
    direction: SortDirection! = ASC
  }

  extend type Query {
    """
    A page of the audit log, newest first when sort is null or empty (see SortDirection). limit is 1 to 100 (50 by default), offset at
    least 0. Errors: BAD_USER_INPUT.
    """
    auditEvents(filter: AuditEventFilter, sort: [AuditEventSort!], limit: Int = 50, offset: Int = 0): AuditEventPage!

    """
    Every action the log can be filtered by, sorted.
    """
    auditActions: [String!]!
  }
`
