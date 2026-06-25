#requires -Version 5.1
<#
  build.ps1 — Hotel Industry & Executive Briefing
  Fetches hospitality RSS feeds, classifies articles into "Executive Moves" and
  "Industry News", and renders a single static H2A-branded page to dist/index.html.

  Dependency-free: pure PowerShell. Runs locally (Windows PowerShell 5.1) and on
  GitHub Actions (pwsh on ubuntu). Feeds that fail are skipped, never fatal.
#>

$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$ProgressPreference = 'SilentlyContinue'

$root    = Split-Path -Parent $MyInvocation.MyCommand.Path
$distDir = Join-Path $root 'dist'
$config  = Get-Content (Join-Path $root 'feeds.json') -Raw | ConvertFrom-Json

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
# RSS/Atom node values can be a string, a CDATA string, or an XmlElement holding
# inline HTML. Normalize all of those to plain text.
function Node-Text($node) {
    if ($null -eq $node) { return '' }
    if ($node -is [string])                 { return $node }
    if ($node -is [System.Xml.XmlElement])  { return $node.InnerText }
    if ($node -is [System.Array])           { return ($node | ForEach-Object { Node-Text $_ }) -join ' ' }
    if ($node.PSObject.Properties['#text']) { return [string]$node.'#text' }
    return [string]$node
}

function Clean-Text([string]$s) {
    if (-not $s) { return '' }
    $s = $s -replace '<[^>]+>', ' '                 # strip HTML tags
    $s = [System.Net.WebUtility]::HtmlDecode($s)
    $s = $s -replace '\s+', ' '                      # collapse whitespace
    # Common WordPress/RSS boilerplate
    $s = $s -replace '(?i)^\s*Reading Time:\s*[^.]*?minute[s]?\s*', ''
    $s = $s -replace '(?i)\s*The post\b.*?\bappeared first on\b.*$', ''
    $s = $s -replace '(?i)\s*Continue reading\b.*$', ''
    return $s.Trim()
}

function Truncate([string]$s, [int]$n) {
    if ($s.Length -le $n) { return $s }
    $cut = $s.Substring(0, $n)
    $sp  = $cut.LastIndexOf(' ')
    if ($sp -gt ($n * 0.6)) { $cut = $cut.Substring(0, $sp) }
    return $cut.TrimEnd() + '...'
}

function Parse-Date($raw) {
    if (-not $raw) { return $null }
    $raw = "$raw".Trim()
    $dto = [DateTimeOffset]::MinValue
    if ([DateTimeOffset]::TryParse($raw, [ref]$dto)) { return $dto }
    $dt = [DateTime]::MinValue
    if ([DateTime]::TryParse($raw, [ref]$dt))        { return [DateTimeOffset]$dt }
    return $null
}

# Returns 'exec' for leadership/appointment articles, else 'industry'.
function Classify([string]$title, [string]$summary) {
    $t = $title.ToLower()
    $b = ($title + ' ' + $summary).ToLower()

    $roles = '(ceo|cfo|coo|cco|cmo|cto|cio|president|gm|general manager|director|vp|svp|evp|vice president|head of|chief|managing director|executive)'
    # Strong title signals -> executive moves
    $titlePatterns = @(
        '\bappoint',                                   # appoints, appointed, appointment
        "\bname[sd]?\b.*\b$roles",                     # "X named VP", "names ... director"
        "\bnew $roles\b",                              # "new general manager"
        '\bpromot', '\bjoin(s|ing)?\b.*\bas\b', "\bjoin(s|ing)?\b.*\b$roles", '\bhire[sd]?\b',
        '\bsteps? down\b', '\bsucceed', '\btapped\b', '\belevat', '\bto lead\b',
        '\bdeparts?\b', '\bretire', '\bresign', '\bstepping down\b',
        '\b(ceo|cfo|coo|cco|cmo|cto)\b', '\bgeneral manager\b', '\bmanaging director\b',
        "\bappoints? .*\b$roles", '\bappointment',
        '\bexecutive (appointment|move|hire|team)', '\bleadership (team|change|appointment|hire|role)',
        '\bpeople on the move\b'
    )
    foreach ($p in $titlePatterns) {
        if ($t -match $p) { return 'exec' }
    }
    # Body fallback: appointment phrasing anywhere
    if ($b -match '\bhas (been )?(named|appointed|promoted|hired)\b') { return 'exec' }
    if ($b -match '\bas (its |their |the )?(new )?(ceo|cfo|coo|president|general manager|managing director)\b') { return 'exec' }

    return 'industry'
}

function Norm-Key([string]$s) {
    return ($s.ToLower() -replace '[^a-z0-9]', '')
}

# --- U.S. relevance ---------------------------------------------------------
# Allowlist of U.S. signals (states, big cities, country terms). Foreign denylist
# of countries/regions/major non-U.S. cities. Logic: an explicit U.S. signal keeps
# the article; otherwise an explicit foreign signal drops it; otherwise (no location
# cue at all, e.g. a general trend piece) it is kept, since our core feeds are U.S.
# trade publications. Heuristic, not perfect — tune the lists below as needed.
$usSignals = @(
  'united states','u\.s\.','u\.s\.a','\busa\b','\bamerica','\bamerican\b',
  'alabama','alaska','arizona','arkansas','california','colorado','connecticut','delaware',
  'florida','georgia','hawaii','idaho','illinois','indiana','iowa','kansas','kentucky',
  'louisiana','maine','maryland','massachusetts','michigan','minnesota','mississippi',
  'missouri','montana','nebraska','nevada','new hampshire','new jersey','new mexico',
  'new york','north carolina','north dakota','ohio','oklahoma','oregon','pennsylvania',
  'rhode island','south carolina','south dakota','tennessee','texas','utah','vermont',
  'virginia','washington','west virginia','wisconsin','wyoming',
  'los angeles','san francisco','san diego','las vegas','chicago','houston','dallas',
  'austin','miami','orlando','atlanta','boston','seattle','denver','nashville','phoenix',
  'scottsdale','philadelphia','new orleans','honolulu','maui','waikiki','wailea','napa',
  'aspen','charleston','savannah','palm beach','palm springs','coronado','cincinnati',
  'pittsburgh','minneapolis','tampa','sacramento','anaheim','brooklyn','manhattan',
  'beverly hills','santa monica','sonoma','park city','jackson hole'
)
$foreignSignals = @(
  'united kingdom','\bu\.k\.\b','\buk\b','london','england','scotland','wales','ireland','dublin',
  'paris','france','french','germany','german','frankfurt','berlin','munich','madrid','spain',
  'spanish','barcelona','italy','italian','rome','milan','venice','portugal','lisbon','porto',
  'europe','european','asia','asian','india','indian','mumbai','delhi','bengaluru','bangalore',
  'china','chinese','beijing','shanghai','hong kong','singapore','japan','japanese','tokyo',
  'korea','seoul','maldives','dubai','abu dhabi','\buae\b','qatar','doha','saudi','riyadh','jeddah',
  'middle east','africa','african','egypt','cairo','nigeria','kenya','morocco','marrakech',
  'australia','australian','sydney','melbourne','brisbane','new zealand','auckland',
  'canada','canadian','toronto','ontario','vancouver','montreal','quebec','calgary',
  'mexico','cancun','cabo','caribbean','bahamas','jamaica','bali','indonesia','jakarta',
  'thailand','bangkok','phuket','vietnam','hanoi','philippines','manila','malaysia',
  'kuala lumpur','poland','warsaw','netherlands','amsterdam','switzerland','zurich','geneva',
  'austria','vienna','greece','athens','santorini','turkey','istanbul','brazil','argentina',
  'sri lanka','galle','colombo','nepal','fiji','tahiti','maldivian','south america','latin america',
  # India (frequent in global brand-expansion stories)
  'jaipur','goa','pune','chennai','hyderabad','kolkata','ahmedabad','kochi','gurugram','gurgaon',
  'noida','agra','udaipur','rishikesh','adani',
  # Asia-Pacific
  'chiang mai','da nang','cebu','osaka','kyoto','taipei','taiwan','macau','guangzhou','shenzhen',
  'chengdu','hangzhou','perth','adelaide','gold coast','wellington','queenstown','christchurch',
  # Middle East & Africa
  'muscat','oman','bahrain','manama','kuwait','amman','jordan','beirut','lebanon','sharjah',
  'ras al khaimah','lagos','accra','ghana','johannesburg','cape town','south africa','ethiopia',
  'tanzania','zanzibar','mauritius','seychelles','rwanda','kigali',
  # Europe
  'brussels','belgium','copenhagen','denmark','stockholm','sweden','oslo','norway','helsinki',
  'finland','prague','czech','budapest','hungary','krakow','lyon','nice','cannes','marseille',
  'cologne','dusseldorf','stuttgart','seville','malaga','marbella','ibiza','mallorca','majorca',
  'edinburgh','glasgow','leeds','liverpool','belfast','basel','rotterdam','the hague','antwerp',
  'reykjavik','iceland',
  # Latin America & Caribbean
  'rio de janeiro','sao paulo','lima','peru','bogota','colombia','santiago','chile','quito',
  'ecuador','costa rica','montevideo','uruguay','cartagena','punta cana','dominican republic',
  'puerto vallarta','los cabos','riviera maya','tulum','mexico city','guadalajara','monterrey',
  'aruba','barbados','st lucia','turks and caicos','antigua','grenada','curacao','cayman',
  'anguilla','bermuda','nassau','montego bay',
  # Canada
  'ottawa','edmonton','winnipeg','halifax','banff','whistler'
)
$usRegex      = '(?i)\b(' + ($usSignals -join '|') + ')\b'
$foreignRegex = '(?i)\b(' + ($foreignSignals -join '|') + ')\b'

function Test-USRelevant([string]$text) {
    if ($text -match $usRegex)      { return $true }   # explicit U.S. cue wins
    if ($text -match $foreignRegex) { return $false }  # explicit foreign cue drops
    return $true                                       # no location cue -> keep
}

# --- Near-duplicate detection ----------------------------------------------
# Same story syndicated across outlets often has near-identical (not identical)
# headlines, which an exact-match check misses. Compare significant-word sets and
# treat titles above a similarity threshold as the same story.
$dupStop = @('the','and','for','with','from','its','new','will','has','have','that','this',
             'hotel','hotels','resort','resorts','inn','suites','spa','group','company','announces',
             'announced','launches','launch','opens','open','first','amid')
function Token-Set([string]$title) {
    $t = ($title.ToLower() -replace '[^a-z0-9 ]', ' ')
    $words = $t -split '\s+' | Where-Object { $_.Length -ge 3 -and ($dupStop -notcontains $_) }
    return @($words | Select-Object -Unique)
}
function Jaccard($a, $b) {
    if ($a.Count -eq 0 -or $b.Count -eq 0) { return 0 }
    $inter = @($a | Where-Object { $b -contains $_ }).Count
    $union = $a.Count + $b.Count - $inter
    if ($union -le 0) { return 0 }
    return $inter / $union
}

# --- H2A client matching ----------------------------------------------------
# Returns the list of client/owner names whose terms appear in the text.
$clients = @($config.clients)
$clientType = @{}
foreach ($c in $clients) { $clientType["$($c.name)"] = "$($c.type)" }
function Match-Clients([string]$text) {
    $hits = @()
    foreach ($c in $clients) {
        foreach ($term in $c.terms) {
            if ($text -match ('(?i)\b' + [regex]::Escape($term) + '\b')) { $hits += "$($c.name)"; break }
        }
    }
    return @($hits | Select-Object -Unique)
}

# ---------------------------------------------------------------------------
# Fetch + parse feeds
# ---------------------------------------------------------------------------
$articles = @()
$sourcesOk = @()
$sourcesFail = @()
$skippedForeign = 0

foreach ($feed in $config.feeds) {
    try {
        $resp = Invoke-WebRequest -Uri $feed.url -UseBasicParsing -TimeoutSec 25 `
                    -Headers @{ 'User-Agent' = 'Mozilla/5.0 (compatible; H2A-NewsBot/1.0)' }
        $xml  = [xml]$resp.Content

        $items = @()
        if ($xml.rss)  { $items += @($xml.rss.channel.item) }
        if ($xml.feed)  { $items += @($xml.feed.entry) }
        $items = $items | Where-Object { $_ }

        $count = 0
        foreach ($it in $items) {
            # Link: RSS string, or Atom <link href=...>
            $link = $null
            if ($it.link -is [string]) { $link = $it.link }
            elseif ($it.link.href)      { $link = $it.link.href }
            elseif ($it.link)           { $link = @($it.link)[0].href }

            $title = Clean-Text (Node-Text $it.title)
            if (-not $title -or -not $link) { continue }

            $rawDesc = if ($it.description) { Node-Text $it.description }
                       elseif ($it.summary)  { Node-Text $it.summary }
                       elseif ($it.content)  { Node-Text $it.content }
                       else { '' }
            $summary = Truncate (Clean-Text $rawDesc) 220

            $text        = "$title $summary"
            $isUS        = Test-USRelevant $text
            $clientHits  = Match-Clients $text

            # U.S.-only filter: drop clearly non-U.S. articles. Applies to every tab,
            # including H2A Clients (so foreign owner/property news is excluded).
            if ($config.usOnly -and -not $isUS) {
                $skippedForeign++
                continue
            }

            # Per-feed category override (e.g. a dedicated appointments feed) wins;
            # otherwise classify by keywords.
            $cat = if ($feed.category) { "$($feed.category)" } else { Classify $title $summary }

            $rawDate = if ($it.pubDate) { "$($it.pubDate)" }
                       elseif ($it.published) { "$($it.published)" }
                       elseif ($it.updated)   { "$($it.updated)" }
                       elseif ($it.date)      { "$($it.date)" }
                       else { $null }
            $date = Parse-Date $rawDate

            $articles += [pscustomobject]@{
                Title    = $title
                Link     = "$link".Trim()
                Summary  = $summary
                Date     = $date
                Source   = $feed.name
                Category = $cat
                IsUS     = $isUS
                Clients  = $clientHits
                Key      = (Norm-Key $title)
            }
            $count++
        }
        $sourcesOk += "$($feed.name) ($count)"
        Write-Host "OK   $($feed.name): $count items"
    }
    catch {
        $sourcesFail += $feed.name
        Write-Host "FAIL $($feed.name): $($_.Exception.Message)"
    }
}

if ($articles.Count -eq 0) {
    throw "No articles fetched from any feed. Aborting so the live site is not overwritten with an empty page."
}

# ---------------------------------------------------------------------------
# Dedupe: exact title, same URL, AND near-identical headlines across sources.
# ---------------------------------------------------------------------------
$DUP_THRESHOLD = 0.5
$kept       = [System.Collections.ArrayList]::new()
$keptTokens = [System.Collections.ArrayList]::new()
$seenKey    = @{}
$seenLink   = @{}
$dupExamples = @()

foreach ($a in $articles) {
    $linkKey = ($a.Link.ToLower() -replace '[#?].*$', '').TrimEnd('/')
    if ($seenKey.ContainsKey($a.Key))   { $dupExamples += "exact title: $($a.Title) [$($a.Source)]"; continue }
    if ($seenLink.ContainsKey($linkKey)){ $dupExamples += "same link:   $($a.Title) [$($a.Source)]"; continue }

    $tok = Token-Set $a.Title
    $isDup = $false
    for ($i = 0; $i -lt $keptTokens.Count; $i++) {
        if ((Jaccard $tok $keptTokens[$i]) -ge $DUP_THRESHOLD) {
            $dupExamples += "near-dup:    $($a.Title) [$($a.Source)]  ~  $($kept[$i].Title) [$($kept[$i].Source)]"
            $isDup = $true; break
        }
    }
    if ($isDup) { continue }

    [void]$kept.Add($a); [void]$keptTokens.Add($tok)
    $seenKey[$a.Key] = $true; $seenLink[$linkKey] = $true
}
$unique = @($kept)
$removedDupes = $articles.Count - $unique.Count

Write-Host "`nFetched $($articles.Count) U.S.-relevant articles; removed $removedDupes duplicate(s); skipped $skippedForeign non-U.S."
if ($dupExamples.Count) {
    Write-Host "Duplicates removed:"
    $dupExamples | Select-Object -First 20 | ForEach-Object { Write-Host "  - $_" }
}

$sorted = $unique | Sort-Object -Property @{ Expression = {
    if ($_.Date) { $_.Date } else { [DateTimeOffset]::MinValue }
}; Descending = $true }

# Cap each source's contribution, then round-robin interleave so the list mixes
# sources instead of stacking one feed's articles together. Date order is kept
# within each source. Input must already be sorted newest-first.
function Distribute($items, [int]$perSource, [int]$total) {
    $queues = @{}
    $order  = @()
    foreach ($a in $items) {
        if (-not $queues.ContainsKey($a.Source)) { $queues[$a.Source] = @(); $order += $a.Source }
        if ($queues[$a.Source].Count -lt $perSource) { $queues[$a.Source] += $a }
    }
    $result = [System.Collections.ArrayList]::new()
    $i = 0; $added = $true
    while ($added -and $result.Count -lt $total) {
        $added = $false
        foreach ($src in $order) {
            if ($queues[$src].Count -gt $i) {
                [void]$result.Add($queues[$src][$i]); $added = $true
                if ($result.Count -ge $total) { break }
            }
        }
        $i++
    }
    return @($result)
}

$maxN = [int]$config.maxPerSection
$perSrc = if ($config.maxPerSource) { [int]$config.maxPerSource } else { $maxN }
# Executive Moves / Industry News are U.S.-only; client articles may be foreign so
# they are excluded here and shown only on the Clients tab.
$exec     = Distribute (@($sorted | Where-Object { $_.Category -eq 'exec' -and $_.IsUS }))     $perSrc $maxN

# Keep the two sections "somewhat even": cap Industry at balanceRatio x the number
# of executive articles (executive content is inherently scarcer). Set balanceRatio
# very high in feeds.json to effectively disable this.
$industryMax = $maxN
if ($config.balanceRatio -and $exec.Count -gt 0) {
    $ratioCap = [int][Math]::Ceiling($exec.Count * [double]$config.balanceRatio)
    $industryMax = [Math]::Min($maxN, [Math]::Max($ratioCap, 12))
}
$industry = Distribute (@($sorted | Where-Object { $_.Category -eq 'industry' -and $_.IsUS })) $perSrc $industryMax

# H2A Clients tab: every deduped article mentioning a client/owner. Sort so news
# about an actual implementation property ranks above broad owner-group news.
$clientArticles = @($sorted | Where-Object { $_.Clients.Count -gt 0 }) |
    Sort-Object -Property `
        @{ Expression = { @($_.Clients | Where-Object { $clientType[$_] -eq 'property' }).Count -gt 0 }; Descending = $true }, `
        @{ Expression = { if ($_.Date) { $_.Date } else { [DateTimeOffset]::MinValue } }; Descending = $true } |
    Select-Object -First $maxN

Write-Host "`nShowing $($exec.Count) executive, $($industry.Count) industry, $($clientArticles.Count) client (of $($unique.Count) unique fetched)"
Write-Host "Executive Moves source mix:"
$exec | Group-Object Source | Sort-Object Count -Descending | ForEach-Object { Write-Host ("  {0,-32} {1}" -f $_.Name, $_.Count) }
Write-Host "Industry News source mix:"
$industry | Group-Object Source | Sort-Object Count -Descending | ForEach-Object { Write-Host ("  {0,-32} {1}" -f $_.Name, $_.Count) }
Write-Host "H2A Clients matched:"
$clientArticles | ForEach-Object { $_.Clients } | Group-Object | Sort-Object Count -Descending | ForEach-Object { Write-Host ("  {0,-32} {1}" -f $_.Name, $_.Count) }
if ($clientArticles.Count -eq 0) { Write-Host "  (no client matches today)" }

# ---------------------------------------------------------------------------
# Render HTML
# ---------------------------------------------------------------------------
function Esc([string]$s) { return [System.Net.WebUtility]::HtmlEncode($s) }

function Render-Card($a, [bool]$showClients = $false) {
    $when = if ($a.Date) { $a.Date.ToString('MMM d, yyyy') } else { '' }
    $sum  = if ($a.Summary) { "<p class=`"sum`">$(Esc $a.Summary)</p>" } else { '' }
    $ctags = ''
    if ($showClients -and $a.Clients.Count) {
        $pills = ($a.Clients | ForEach-Object {
            $cls = if ($clientType[$_] -eq 'property') { 'ctag prop' } else { 'ctag' }
            "<span class=`"$cls`">$(Esc $_)</span>"
        }) -join ''
        $ctags = "<div class=`"ctags`">$pills</div>"
    }
    @"
      <article class="card">
        <div class="meta"><span class="src">$(Esc $a.Source)</span><span class="dot">&middot;</span><span class="date">$when</span></div>
        <h3><a href="$(Esc $a.Link)" target="_blank" rel="noopener">$(Esc $a.Title)</a></h3>
        $ctags
        $sum
      </article>
"@
}

$execCards     = ($exec     | ForEach-Object { Render-Card $_ }) -join "`n"
$industryCards = ($industry | ForEach-Object { Render-Card $_ }) -join "`n"
$clientCards   = if ($clientArticles.Count) {
    ($clientArticles | ForEach-Object { Render-Card $_ $true }) -join "`n"
} else {
    '<p class="empty">No client-related news today. This tab updates daily &mdash; check back tomorrow.</p>'
}

# Build/updated timestamp. Allow override via BUILD_TIME env (GitHub Actions sets it).
$nowUtc = if ($env:BUILD_TIME) { [DateTimeOffset]::Parse($env:BUILD_TIME) } else { [DateTimeOffset]::UtcNow }
$stamp  = $nowUtc.ToString("MMMM d, yyyy 'at' h:mm tt 'UTC'")
$year   = $nowUtc.Year

$sourceList = ($config.feeds | ForEach-Object { Esc $_.name }) -join ' &middot; '

$html = @"
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>$(Esc $config.siteTitle) | H2A Hospitality Consulting</title>
<meta name="description" content="$(Esc $config.siteSubtitle)">
<style>
  :root{
    --teal:#29B9D3; --navy:#1A2B45; --ltteal:#D6F0F5;
    --dgray:#333333; --mgray:#666666; --lgray:#F2F2F2; --white:#FFFFFF;
  }
  *{box-sizing:border-box;}
  body{margin:0;background:var(--lgray);color:var(--dgray);
    font-family:Calibri,Arial,'Segoe UI',sans-serif;line-height:1.5;font-size:16px;}
  a{color:var(--navy);}
  header.site{background:var(--navy);color:#fff;padding:28px 20px 22px;}
  header.site .wrap{max-width:1100px;margin:0 auto;}
  .brand{font-size:13px;letter-spacing:.14em;text-transform:uppercase;color:var(--teal);font-weight:700;}
  header.site h1{margin:6px 0 4px;font-size:30px;font-weight:700;line-height:1.15;}
  header.site p.sub{margin:0;color:#c8d2e0;font-size:16px;}
  .rule{height:4px;background:var(--teal);}
  .updated{max-width:1100px;margin:0 auto;padding:12px 20px;color:var(--mgray);font-size:13px;
    display:flex;flex-wrap:wrap;gap:6px 14px;align-items:center;}
  .updated .pill{background:var(--ltteal);color:var(--navy);border-radius:20px;padding:2px 12px;font-weight:600;}
  .tabs{max-width:1100px;margin:0 auto;padding:0 20px;display:flex;gap:8px;flex-wrap:wrap;}
  .tab{cursor:pointer;border:none;background:#fff;color:var(--navy);font:inherit;font-weight:700;
    padding:10px 18px;border-radius:8px 8px 0 0;border:1px solid #dde3ea;border-bottom:none;
    box-shadow:0 -1px 0 #fff;}
  .tab.active{background:var(--navy);color:#fff;}
  .tab .n{font-weight:400;opacity:.8;font-size:13px;margin-left:6px;}
  main{max-width:1100px;margin:0 auto;padding:0 20px 60px;}
  .panel{display:none;background:#fff;border:1px solid #dde3ea;border-radius:0 8px 8px 8px;padding:8px 4px;}
  .panel.active{display:block;}
  .panel-head{padding:18px 18px 4px;}
  .panel-head h2{margin:0;color:var(--navy);font-size:20px;}
  .panel-head .desc{color:var(--mgray);font-size:14px;margin:2px 0 0;}
  .grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(330px,1fr));gap:2px;padding:12px;}
  .card{background:#fff;border-radius:8px;padding:16px 18px;border:1px solid transparent;
    transition:background .12s,border-color .12s;}
  .card:hover{background:var(--lgray);border-color:#e2e8ef;}
  .card .meta{font-size:12px;color:var(--mgray);text-transform:uppercase;letter-spacing:.04em;
    display:flex;gap:8px;align-items:center;margin-bottom:6px;}
  .card .src{color:var(--teal);font-weight:700;}
  .card .dot{color:#c3ccd6;}
  .card h3{margin:0;font-size:17px;line-height:1.3;font-weight:600;}
  .card h3 a{color:var(--navy);text-decoration:none;}
  .card h3 a:hover{color:var(--teal);text-decoration:underline;}
  .card .sum{margin:8px 0 0;color:var(--dgray);font-size:14px;}
  .card .ctags{margin:7px 0 0;display:flex;flex-wrap:wrap;gap:5px;}
  .card .ctag{background:var(--lgray);color:var(--mgray);font-size:11px;font-weight:700;
    border-radius:20px;padding:2px 10px;letter-spacing:.02em;border:1px solid #e2e8ef;}
  .card .ctag.prop{background:var(--teal);color:#fff;border-color:var(--teal);}
  .empty{padding:28px 20px;color:var(--mgray);font-size:15px;}
  footer{max-width:1100px;margin:0 auto;padding:24px 20px 50px;color:var(--mgray);font-size:13px;}
  footer .src-list{color:var(--mgray);margin-top:6px;}
  @media(max-width:560px){header.site h1{font-size:24px;}.grid{grid-template-columns:1fr;}}
</style>
</head>
<body>
<header class="site">
  <div class="wrap">
    <div class="brand">$(Esc $config.preparedBy)</div>
    <h1>$(Esc $config.siteTitle)</h1>
    <p class="sub">$(Esc $config.siteSubtitle)</p>
  </div>
</header>
<div class="rule"></div>

<div class="updated">
  <span class="pill">Updated daily</span>
  <span>Last refreshed: $stamp</span>
</div>

<div class="tabs">
  <button class="tab active" data-tab="clients">H2A Clients<span class="n">$($clientArticles.Count)</span></button>
  <button class="tab" data-tab="exec">Executive Moves<span class="n">$($exec.Count)</span></button>
  <button class="tab" data-tab="industry">Industry News<span class="n">$($industry.Count)</span></button>
</div>

<main>
  <section class="panel active" id="clients">
    <div class="panel-head">
      <h2>H2A Clients</h2>
      <p class="desc">News mentioning H2A's active-implementation properties and ownership groups.</p>
    </div>
    <div class="grid">
$clientCards
    </div>
  </section>

  <section class="panel" id="exec">
    <div class="panel-head">
      <h2>Executive Moves</h2>
      <p class="desc">Appointments, promotions, and leadership changes across the hotel industry.</p>
    </div>
    <div class="grid">
$execCards
    </div>
  </section>

  <section class="panel" id="industry">
    <div class="panel-head">
      <h2>Industry News</h2>
      <p class="desc">Openings, brands, operations, deals, and market trends.</p>
    </div>
    <div class="grid">
$industryCards
    </div>
  </section>
</main>

<footer>
  <strong>$(Esc $config.preparedBy)</strong><br>
  Aggregated from publicly available hospitality news feeds. Headlines and summaries link to the original publishers; all rights remain with the respective sources.
  <div class="src-list">Sources: $sourceList</div>
  <div style="margin-top:8px;">&copy; $year $(Esc $config.preparedBy). For internal and client reference.</div>
</footer>

<script>
  document.querySelectorAll('.tab').forEach(function(btn){
    btn.addEventListener('click', function(){
      document.querySelectorAll('.tab').forEach(function(b){b.classList.remove('active');});
      document.querySelectorAll('.panel').forEach(function(p){p.classList.remove('active');});
      btn.classList.add('active');
      document.getElementById(btn.dataset.tab).classList.add('active');
    });
  });
</script>
</body>
</html>
"@

if (-not (Test-Path $distDir)) { New-Item -ItemType Directory -Path $distDir | Out-Null }
$outFile = Join-Path $distDir 'index.html'
$html | Out-File -FilePath $outFile -Encoding utf8

Write-Host "`nWrote $outFile"
Write-Host "Sources OK: $($sourcesOk -join ', ')"
if ($sourcesFail.Count) { Write-Host "Sources FAILED: $($sourcesFail -join ', ')" }
