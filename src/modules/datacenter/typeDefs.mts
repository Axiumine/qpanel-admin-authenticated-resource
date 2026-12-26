export const typeDefs = /* GraphQL */ `
  """
  A place the agency's servers run in: a provider's datacenter, an office, a rack at home. Each server is in one (servers), and a
  database instance names the datacenters its nodes are in.
  """
  type Datacenter {
    id: ID!
    name: String!

    """
    Who runs it: one of the datacenter providers of the settings, or null.
    """
    idDatacenterProvider: ID

    """
    The provider's name, so a list needs no second query. Null when the datacenter names none.
    """
    providerName: String

    """
    Where it is (fsn1, Milan, rack 3). A datacenter has this, a geoRegion or both.
    """
    region: String

    """
    Its place in the world, the one the map shows. Null when none was chosen.
    """
    geoRegion: GeoRegion
    notes: String

    """
    The centre and zoom level the map of this datacenter was left at, on its page. Null until it was first moved or zoomed, and again
    once the coordinates of its geoRegion change.
    """
    mapView: DatacenterMapView

    """
    ISO 8601, UTC.
    """
    createdAt: String!

    """
    ISO 8601, UTC.
    """
    updatedAt: String!
  }

  """
  A place in the world: the name OpenStreetMap gives it and its coordinates, in degrees.
  """
  type GeoRegion {
    name: String!
    latitude: Float!
    longitude: Float!
  }

  """
  name is 1 to 300 characters; latitude -90 to 90; longitude -180 to 180.
  """
  input GeoRegionInput {
    name: String!
    latitude: Float!
    longitude: Float!
  }

  """
  The centre and zoom level (0 to 19) the datacenter map was left at.
  """
  type DatacenterMapView {
    latitude: Float!
    longitude: Float!
    zoom: Int!
  }

  input DatacenterMapViewInput {
    latitude: Float!
    longitude: Float!
    zoom: Int!
  }

  """
  A datacenter that has a GEO Region, as the map shows it, with the names of its servers.
  """
  type DatacenterLocation {
    id: ID!
    name: String!
    idDatacenterProvider: ID
    providerName: String

    """
    The provider's map colour, #rrggbb, or null: the marker then has the map's own.
    """
    providerColor: String
    geoRegion: GeoRegion!
    servers: [String!]!
  }

  type DatacenterMap {
    """
    Null until the map was first moved or zoomed.
    """
    view: DatacenterMapView

    """
    Every datacenter with a GEO Region, by name.
    """
    locations: [DatacenterLocation!]!
  }

  """
  One page of datacenters and how many match in all.
  """
  type DatacenterPage {
    items: [Datacenter!]!
    total: Int!
  }

  """
  What datacenters can be sorted by. Text is compared case-insensitively, and a datacenter with no value for the field comes last.
  """
  enum DatacenterSortField {
    NAME
    PROVIDER
    REGION
    GEO_REGION
    CREATED_AT
    UPDATED_AT
  }

  input DatacenterSort {
    field: DatacenterSortField!
    direction: SortDirection! = ASC
  }

  input DatacenterInput {
    """
    1 to 100 characters, unique.
    """
    name: String!

    """
    A datacenter provider of the settings. Null for none.
    """
    idDatacenterProvider: ID

    """
    Up to 100 characters. Blank or null for none. region, geoRegion or both are required.
    """
    region: String

    """
    Null for none.
    """
    geoRegion: GeoRegionInput

    """
    Up to 10000 characters. Blank or null for none.
    """
    notes: String
  }

  """
  What updateDatacenter changes. A field that is absent stays as it is; idDatacenterProvider, region, geoRegion and notes accept null
  (or, for a text, a blank one) to clear the value, but a datacenter keeps a region or a geoRegion.
  """
  input DatacenterUpdateInput {
    name: String
    idDatacenterProvider: ID
    region: String
    geoRegion: GeoRegionInput
    notes: String
  }

  """
  The column filters of datacenters. Each field given narrows the list, and all of them apply with the search. A text matches
  anywhere in the value, ignoring case (% and _ match themselves), and a blank one is as absent as null.
  """
  input DatacenterFilter {
    name: String
    providerName: String
    region: String
    geoRegion: String
    createdAt: DayRange
  }

  extend type Query {
    """
    A page of datacenters. search matches the name, the provider's name, the region and the GEO Region's name anywhere in them, ignoring case (% and _ match
    themselves); sort defaults to NAME ASC (see SortDirection); limit is 1 to 100; ties are broken by id, so pages are stable.
    Errors: BAD_USER_INPUT.
    """
    datacenters(
      search: String
      filter: DatacenterFilter
      sort: [DatacenterSort!]
      limit: Int = 25
      offset: Int = 0
    ): DatacenterPage!

    """
    One datacenter. Errors: NOT_FOUND.
    """
    datacenter(id: ID!): Datacenter!

    """
    The datacenters on the world map, and the view it was left at.
    """
    datacenterMap: DatacenterMap!

    """
    Up to five places OpenStreetMap knows by this text (1 to 200 characters), best first. One search a second for everyone
    together. Errors: BAD_USER_INPUT, RATE_LIMITED, GEOCODER_UNAVAILABLE.
    """
    geoRegionSearch(query: String!): [GeoRegion!]!
  }

  extend type Mutation {
    """
    Errors: BAD_USER_INPUT (a field is refused, no such provider), CONFLICT (the name is taken).
    """
    createDatacenter(input: DatacenterInput!): Datacenter!

    """
    Errors: NOT_FOUND, BAD_USER_INPUT, CONFLICT (the name is taken).
    """
    updateDatacenter(id: ID!, input: DatacenterUpdateInput!): Datacenter!

    """
    Answers true. Errors: NOT_FOUND, CONFLICT (a database instance still has a node in this datacenter, or it still has a server).
    """
    deleteDatacenter(id: ID!): Boolean!

    """
    Keeps the centre and zoom level of the datacenter map. Answers true. Errors: BAD_USER_INPUT.
    """
    saveDatacenterMapView(view: DatacenterMapViewInput!): Boolean!

    """
    Keeps the centre and zoom level of the map of one datacenter. Answers true. Errors: NOT_FOUND, BAD_USER_INPUT.
    """
    saveDatacenterDetailMapView(id: ID!, view: DatacenterMapViewInput!): Boolean!
  }
`
