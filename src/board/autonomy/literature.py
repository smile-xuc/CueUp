"""Read public abstracts on a worker. TERM and PRIMARY are JSON data from CueUp."""
import html
import json
import re
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None


def get(url, **params):
    req = urllib.request.Request(url + "?" + urllib.parse.urlencode(params),
                                 headers={"User-Agent": "CueUp/0.3 (literature reader)"})
    with urllib.request.build_opener(NoRedirect).open(req, timeout=14) as response:
        data = response.read(1048577)
        if len(data) > 1048576:
            raise ValueError("oversize")
        return data


def clean(text):
    return " ".join(re.sub("<[^>]*>", " ", html.unescape(text)).split())


def search(term, primary):
    if not re.fullmatch(r"[A-Za-z][A-Za-z -]{2,58}", term):
        return []
    papers = []
    query = 'SRC:MED AND HAS_ABSTRACT:Y AND TITLE_ABS:"' + term + '"'
    if primary:
        if not re.fullmatch(r"[1-9][0-9]{4,8}", primary):
            return []
        xml = get("https://eutils.ncbi.nlm.nih.gov/entrez/eutils/efetch.fcgi",
                  db="pubmed", id=primary, retmode="xml")
        entry = ET.fromstring(xml).find("./PubmedArticle/MedlineCitation")
        if entry is None or entry.findtext("PMID") != primary:
            return []
        abstract = clean(" ".join("".join(p.itertext()) for p in entry.findall(
            "./Article/Abstract/AbstractText")))
        if len(abstract) < 200 or len(abstract) > 6000:
            return []
        papers.append(dict(id=primary, abstract=abstract))
        query += ' AND NOT EXT_ID:' + primary + ' sort_cited:y'
    results = json.loads(get("https://www.ebi.ac.uk/europepmc/webservices/rest/search",
                             query=query, format="json", resultType="core", pageSize=12))
    seen = {primary}
    for row in results["resultList"]["result"]:
        pmid = str(row.get("pmid", ""))
        if pmid in seen or not re.fullmatch(r"[1-9][0-9]{4,8}", pmid):
            continue
        if row.get("isRetracted") == "Y" or "retract" in str(row.get("pubTypeList", {})).lower():
            continue
        title = clean(row.get("title", ""))
        abstract = clean(row.get("abstractText", ""))
        if not title or not 200 <= len(abstract) <= 4500:
            continue
        seen.add(pmid)
        papers.append(dict(id=pmid, title=title[:240], abstract=abstract))
        if len(papers) == 4:
            break
    return papers


try:
    print(json.dumps(search(TERM, PRIMARY), ensure_ascii=True))
except Exception:
    print("[]")
