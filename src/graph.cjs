const { keyPattern, signature } = require('./engine')
const queryKey = '0544190c-655f-4af9-a17b-51fc4c7a06d9'
const op = 'RecallGraph_findChildren'
const QUERY = `query RecallGraph_findChildren($queryKey: String!, $queryParams: CypherRequestParams, $after: String) {
 customQuery(queryKey: $queryKey, queryParams: $queryParams, first: 25, after: $after) {
  edges { node { columns { key value {
   __typename
   ... on CypherQueryResultNode { id data { __typename ... on JiraWorkItem { key summary } } }
  } } } }
  pageInfo { hasNextPage endCursor }
 }
}`
async function readHierarchy(client, ari) {
  const edges = [],
    seen = new Set()
  let after = null
  const incomplete = () =>
    Error('Teamwork Graph returned incomplete child data. No suggestions available.')
  for (let page = 0; page < 4; page++) {
    const response = await client.requestTeamworkGraph(
      QUERY,
      { queryKey, queryParams: { id: ari }, after },
      op,
    )
    if (!response.ok) throw Error('Teamwork Graph unavailable (HTTP ' + response.status + ').')
    const body = await response.json()
    if (body?.errors?.length) {
      const ext = body.errors[0]?.extensions
      const code = String(ext?.code || ext?.classification || 'query failed')
        .replace(/[^a-z0-9_-]/gi, '')
        .slice(0, 48)
      const ref = body.extensions?.request_id
      throw Error(
        'Teamwork Graph unavailable: ' +
          code +
          (/^[a-z0-9_-]{8,64}$/i.test(ref || '') ? ' ref ' + ref : ''),
      )
    }
    const part = body?.data?.customQuery
    if (!Array.isArray(part?.edges) || typeof part.pageInfo?.hasNextPage !== 'boolean')
      throw incomplete()
    for (const edge of part.edges) {
      const cols = edge?.node?.columns
      if (!Array.isArray(cols) || cols.length !== 1 || cols[0]?.key !== 'child') throw incomplete()
      const value = cols[0].value,
        item = value?.data
      if (
        value?.__typename !== 'CypherQueryResultNode' ||
        item?.__typename !== 'JiraWorkItem' ||
        !keyPattern.test(item.key || '') ||
        typeof item.summary !== 'string'
      )
        throw incomplete()
      edges.push({ node: { key: item.key, title: item.summary } })
    }
    if (!part.pageInfo.hasNextPage)
      return { data: { children: { edges, pageInfo: { hasNextPage: false } } } }
    after = part.pageInfo.endCursor
    if (typeof after !== 'string' || !after || seen.has(after)) throw incomplete()
    seen.add(after)
  }
  return { data: { children: { edges, pageInfo: { hasNextPage: true } } } }
}
function graphAri(cloudId, id) {
  if (typeof cloudId !== 'string' || !/^[a-zA-Z0-9-]+$/.test(cloudId) || !/^\d+$/.test(String(id)))
    throw Error('Jira resource identity unavailable.')
  return 'ari:cloud:jira:' + cloudId + ':issue/' + id
}
function summarizeGraph(payload, doc, incidentKey) {
  if (payload?.errors?.length || !payload?.data) throw Error('Incomplete Teamwork Graph result.')
  const connected = new Map()
  const part = payload.data.children
  if (!Array.isArray(part?.edges) || typeof part.pageInfo?.hasNextPage !== 'boolean')
    throw Error('Incomplete child list.')
  const truncated = part.pageInfo.hasNextPage
  for (const edge of part.edges) {
    const node = edge.node
    if (
      !node ||
      !keyPattern.test(node.key || '') ||
      node.key === incidentKey ||
      typeof node.title !== 'string'
    )
      throw Error('Invalid child.')
    if (connected.has(node.key) && connected.get(node.key).title !== node.title)
      throw Error('Inconsistent child data.')
    connected.set(node.key, { key: node.key, title: node.title, relations: ['Child'] })
  }
  const rows = doc.current.shipments,
    assigned = new Set(rows.map((r) => r.taskKey).filter(Boolean))
  const suggestions = [],
    ambiguous = []
  // Do not treat arbitrary related issues as shipments; only exact, unique ID matches.
  const matching = (title, id) =>
    title
      .toUpperCase()
      .split(/[^A-Z0-9_.-]+/)
      .includes(id)
  const candidates = [...connected.values()]
  for (const row of rows.filter((r) => !r.taskKey)) {
    const found = candidates.filter(
      (x) =>
        matching(x.title, row.shipment) &&
        !assigned.has(x.key) &&
        rows.filter((r) => matching(x.title, r.shipment)).length === 1,
    )
    if (found.length === 1)
      suggestions.push({ shipment: row.shipment, key: found[0].key, title: found[0].title })
    else if (found.length > 1)
      ambiguous.push({ shipment: row.shipment, keys: found.map((x) => x.key) })
  }
  // No assertion of completeness from empty, partial, or recently indexed results.
  return {
    items: candidates.map((x) => ({ ...x, mapped: assigned.has(x.key) })),
    suggestions: truncated ? [] : suggestions,
    ambiguous,
    truncated,
    mappedCount: candidates.filter((x) => assigned.has(x.key)).length,
    notSeen: [...assigned].filter((k) => !connected.has(k)),
  }
}
function withoutCurrentLinks(doc) {
  const copy = JSON.parse(JSON.stringify(doc))
  for (const row of copy.current.shipments) row.taskKey = null
  return signature(copy)
}
function isBundledFixture(doc, samples) {
  return Object.values(samples).some((s) => signature(s) === withoutCurrentLinks(doc))
}
function preserveCurrentLinks(next, old) {
  const copy = JSON.parse(JSON.stringify(next)),
    keys = new Map(
      (old?.current?.shipments || []).filter((r) => r.taskKey).map((r) => [r.shipment, r.taskKey]),
    )
  for (const row of copy.current.shipments)
    if (keys.has(row.shipment)) row.taskKey = keys.get(row.shipment)
  return copy
}
module.exports = {
  readHierarchy,
  QUERY,
  graphAri,
  summarizeGraph,
  isBundledFixture,
  preserveCurrentLinks,
}
