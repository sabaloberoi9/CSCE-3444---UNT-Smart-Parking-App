import React, { forwardRef, useCallback, useEffect, useImperativeHandle, useMemo, useRef } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { WebView, type WebViewMessageEvent } from 'react-native-webview';

import type { LatLng } from '../api/types';
import { colors } from '../theme';

/**
 * FR-4, FR-29: the campus map shared by the Map, Park and My Car screens.
 *
 * Rendered as a Leaflet map with OpenStreetMap tiles inside a WebView, so it needs no
 * map API key and works in Expo Go on both platforms. (Expo Go on Android stopped shipping a
 * working Google Maps key in SDK 55, which left react-native-maps drawing a gray box there.)
 * Screens describe what to draw with plain props; taps come back through onPressMarker /
 * onPressPolygon.
 *
 * Offline (FR-29): the WebView keeps Leaflet and the map tiles you've already seen in its cache. If Leaflet
 * can't load at all (first launch with no signal), a small built-in canvas renderer takes over and draws the
 * same lots, buildings, routes and your position from the app's cached campus data, with pan, pinch-zoom and
 * taps, just without street tiles.
 */

export interface MapRegion {
  latitude: number;
  longitude: number;
  latitudeDelta: number;
  longitudeDelta: number;
}

export interface MapMarker {
  id: string;
  lat: number;
  lng: number;
  /** bubble: colored pill with text · pin: colored dot · emoji: large text · me: the user's position */
  kind: 'bubble' | 'pin' | 'emoji' | 'me';
  label?: string;
  color?: string;
  /** Shown in a popup when tapped. */
  title?: string;
  subtitle?: string;
  zIndex?: number;
}

export interface MapPolygon {
  id: string;
  coordinates: [number, number][];
  color: string;
  fillOpacity?: number;
}

export interface MapPolyline {
  id: string;
  coordinates: [number, number][];
  color: string;
  width?: number;
  dashed?: boolean;
}

export interface CampusMapHandle {
  animateToRegion: (region: MapRegion, durationMs?: number) => void;
  /** Center on a point at a street-level zoom (Leaflet zoom levels, 16 = campus blocks, 18 = buildings). */
  centerOn: (lat: number, lng: number, zoom?: number) => void;
}

/** The user's position: blue dot, accuracy circle and a cone showing which way they're facing (TR-19). */
export interface MeDot {
  lat: number;
  lng: number;
  /** degrees clockwise from north, or null when unknown */
  heading?: number | null;
  /** metres (radius of the accuracy circle) */
  accuracy?: number | null;
  /** simulated positions are drawn purple so a demo can't be mistaken for real GPS */
  simulated?: boolean;
}

interface Props {
  style?: StyleProp<ViewStyle>;
  /** Region shown on first render. */
  initialRegion?: MapRegion;
  /** Controlled region: the map moves whenever this changes. */
  region?: MapRegion;
  markers?: MapMarker[];
  polygons?: MapPolygon[];
  polylines?: MapPolyline[];
  onPressMarker?: (id: string) => void;
  onPressPolygon?: (id: string) => void;
  /** The user's position. Sent on its own channel so GPS updates don't redraw every lot. */
  me?: MeDot | null;
  /** Keep the map centered on `me` at this zoom (navigation). null = don't follow. */
  followZoom?: number | null;
  /** Called when the user drags the map (e.g. to stop following). */
  onUserPan?: () => void;
}

/** TR-19: marker for the user's (real or simulated) position. */
export function meMarker(location: LatLng): MapMarker {
  return { id: 'me', kind: 'me', lat: location.lat, lng: location.lng, title: location.label ?? 'You', zIndex: 1000 };
}

/**
 * OpenStreetMap's tile servers refuse requests with no Referer, and an inline HTML page has no address of its
 * own. Giving the page a base URL (the team's project page) makes tile requests carry a Referer.
 */
const BASE_URL = 'https://github.com/sabaloberoi9/CSCE-3444---UNT-Smart-Parking-App';
// Kept as a module constant: changing the html string makes the WebView reload the page.
const HTML = `<!DOCTYPE html><html><head>
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no">
<link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">
<script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script>
<style>
  html, body, #map { margin: 0; height: 100%; width: 100%; background: #E8ECE9; }
  .c { transform: translate(-50%, -50%); display: inline-block; white-space: nowrap; }
  .bubble { display: inline-flex; align-items: center; justify-content: center; min-width: 30px; height: 24px;
    padding: 0 6px; border-radius: 12px; border: 2px solid #fff; box-sizing: border-box; color: #fff;
    font: 800 12px -apple-system, Roboto, sans-serif; }
  .pin { width: 16px; height: 16px; border-radius: 8px; border: 2px solid #fff; box-sizing: border-box;
    box-shadow: 0 1px 3px rgba(0,0,0,.45); }
  .me { width: 18px; height: 18px; border-radius: 9px; border: 3px solid #fff; box-sizing: border-box;
    background: ${colors.info}; box-shadow: 0 0 0 4px rgba(21,101,192,.25); position: relative; z-index: 2; }
  .me.sim { background: ${colors.demo}; box-shadow: 0 0 0 4px rgba(106,27,154,.25); }
  .mewrap { position: relative; width: 18px; height: 18px; }
  .cone { position: absolute; left: -23px; top: -23px; width: 64px; height: 64px; border-radius: 50%; z-index: 1;
    background: conic-gradient(from -28deg, rgba(21,101,192,.42) 0deg, rgba(21,101,192,0) 56deg, rgba(21,101,192,0) 360deg); }
  .cone.sim { background: conic-gradient(from -28deg, rgba(106,27,154,.42) 0deg, rgba(106,27,154,0) 56deg, rgba(106,27,154,0) 360deg); }
  .emoji { font-size: 22px; line-height: 1; }
  .leaflet-div-icon { background: transparent; border: 0; }
  .leaflet-popup-content { font: 13px -apple-system, Roboto, sans-serif; margin: 8px 10px; }
  .leaflet-popup-content b { display: block; }
  .off { position: absolute; left: 8px; bottom: 8px; z-index: 1000; padding: 4px 10px; border-radius: 11px;
    background: rgba(27,31,28,.78); color: #fff; font: 600 11px -apple-system, Roboto, sans-serif; display: none; }
  .tip { position: absolute; z-index: 1001; transform: translate(-50%, -130%); padding: 6px 10px; border-radius: 10px;
    background: #fff; box-shadow: 0 2px 8px rgba(0,0,0,.25); font: 13px -apple-system, Roboto, sans-serif; white-space: nowrap; }
  canvas { display: block; touch-action: none; }
</style></head><body><div id="map"></div><div id="off" class="off"></div><script>
(function () {
  var post = function (m) { if (window.ReactNativeWebView) window.ReactNativeWebView.postMessage(JSON.stringify(m)); };
  var offEl = document.getElementById('off');
  function notice(text) { offEl.textContent = text || ''; offEl.style.display = text ? 'block' : 'none'; }
  if (!window.L) { offlineMap(post, notice); return; }
  var map = L.map('map', { zoomControl: false, zoomSnap: 0.5, tap: false });
  var tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin', attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
  }).addTo(map);
  tiles.on('tileerror', function () { notice('Offline · street tiles unavailable'); });
  tiles.on('tileload', function () { notice(''); });
  var layers = { polygon: {}, polyline: {}, marker: {} };

  function bounds(r) {
    return [[r.latitude - r.latitudeDelta / 2, r.longitude - r.longitudeDelta / 2],
            [r.latitude + r.latitudeDelta / 2, r.longitude + r.longitudeDelta / 2]];
  }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function iconHtml(m) {
    if (m.kind === 'bubble') return '<div class="c"><div class="bubble" style="background:' + esc(m.color) + '">' + esc(m.label) + '</div></div>';
    if (m.kind === 'emoji') return '<div class="c"><div class="emoji">' + esc(m.label) + '</div></div>';
    if (m.kind === 'me') return '<div class="c"><div class="me"></div></div>';
    return '<div class="c"><div class="pin" style="background:' + esc(m.color || '#00853E') + '"></div></div>';
  }
  function icon(m) { return L.divIcon({ html: iconHtml(m), className: '', iconSize: [0, 0], iconAnchor: [0, 0] }); }
  function popup(m) { return m.title ? '<b>' + esc(m.title) + '</b>' + (m.subtitle ? esc(m.subtitle) : '') : null; }
  function polyStyle(p) { return { color: p.color, weight: 2, fillColor: p.color, fillOpacity: p.fillOpacity == null ? 0.4 : p.fillOpacity }; }
  function lineStyle(p) { return { color: p.color, weight: p.width || 4, dashArray: p.dashed ? '8 6' : null }; }

  // Add/update/remove layers by id so the map doesn't flicker on the 10 s data refresh.
  function sync(kind, items, create, update) {
    var seen = {};
    items.forEach(function (it) {
      seen[it.id] = true;
      var l = layers[kind][it.id];
      if (!l) { l = create(it); l.addTo(map); layers[kind][it.id] = l; } else update(l, it);
    });
    Object.keys(layers[kind]).forEach(function (id) {
      if (!seen[id]) { map.removeLayer(layers[kind][id]); delete layers[kind][id]; }
    });
  }

  window.__update = function (s) {
    sync('polygon', s.polygons || [], function (p) {
      var l = L.polygon(p.coordinates, polyStyle(p));
      l.on('click', function () { post({ type: 'polygon', id: p.id }); });
      return l;
    }, function (l, p) { l.setLatLngs(p.coordinates); l.setStyle(polyStyle(p)); });

    sync('polyline', s.polylines || [], function (p) { return L.polyline(p.coordinates, lineStyle(p)); },
      function (l, p) { l.setLatLngs(p.coordinates); l.setStyle(lineStyle(p)); });

    sync('marker', s.markers || [], function (m) {
      var l = L.marker([m.lat, m.lng], { icon: icon(m), zIndexOffset: m.zIndex || 0 });
      l._sig = JSON.stringify([m.kind, m.label, m.color]);
      var t = popup(m); if (t) l.bindPopup(t);
      l.on('click', function () { post({ type: 'marker', id: m.id }); });
      return l;
    }, function (l, m) {
      l.setLatLng([m.lat, m.lng]);
      var sig = JSON.stringify([m.kind, m.label, m.color]);
      if (sig !== l._sig) { l.setIcon(icon(m)); l._sig = sig; }
      var t = popup(m); if (t) l.bindPopup(t);
    });
  };
  // ---- the user's position (TR-19): dot, heading cone, accuracy circle; optional follow (navigation) ----
  var meMarker = null, meCircle = null, meSig = '', pendingFollow = null, followArg = 0;
  function meHtml(m) {
    var sim = m.simulated ? ' sim' : '';
    var cone = (m.heading == null) ? '' :
      '<div class="cone' + sim + '" style="transform:rotate(' + Math.round(m.heading) + 'deg)"></div>';
    return '<div class="c"><div class="mewrap">' + cone + '<div class="me' + sim + '"></div></div></div>';
  }
  window.__me = function (m, followZoom) {
    if (!m) {
      if (meMarker) { map.removeLayer(meMarker); map.removeLayer(meCircle); meMarker = meCircle = null; }
      return;
    }
    var ll = [m.lat, m.lng];
    var sig = (m.heading == null ? 'x' : Math.round(m.heading / 5)) + (m.simulated ? 's' : '');
    if (!meMarker) {
      meCircle = L.circle(ll, { radius: m.accuracy || 0, stroke: false, fillColor: m.simulated ? '#6A1B9A' : '#1565C0',
        fillOpacity: 0.12, interactive: false }).addTo(map);
      meMarker = L.marker(ll, { icon: L.divIcon({ html: meHtml(m), className: '', iconSize: [0, 0], iconAnchor: [0, 0] }),
        zIndexOffset: 3000, interactive: false }).addTo(map);
      meSig = sig;
    } else {
      meMarker.setLatLng(ll);
      meCircle.setLatLng(ll);
      meCircle.setRadius(m.accuracy || 0);
      if (sig !== meSig) { meMarker.setIcon(L.divIcon({ html: meHtml(m), className: '', iconSize: [0, 0], iconAnchor: [0, 0] })); meSig = sig; }
    }
    if (followZoom) {
      var size = map.getSize();
      if (!size.x || !size.y) { pendingFollow = { ll: ll, z: followZoom }; followArg = 0; return; }
      // first time: jump to the follow zoom; afterwards keep whatever zoom the user pinched to
      if (followZoom !== followArg) { map.setView(ll, followZoom, { animate: true, duration: 0.6 }); followArg = followZoom; }
      else map.panTo(ll, { animate: true, duration: 0.6 });
    } else {
      followArg = 0;
    }
  };
  window.__center = function (lat, lng, zoom) {
    var size = map.getSize();
    if (!size.x || !size.y) { pendingFollow = { ll: [lat, lng], z: zoom || 17 }; return; }
    map.setView([lat, lng], zoom || Math.max(map.getZoom(), 17), { animate: true, duration: 0.5 });
  };
  map.on('dragstart', function () { post({ type: 'pan' }); });

  // While the Map tab is hidden the page is 0×0: remember the camera move and apply it when it's shown again
  var pendingRegion = null;
  window.__setRegion = function (r, animate) {
    var size = map.getSize();
    if (!size.x || !size.y) { pendingRegion = r; return; }
    map.fitBounds(bounds(r), { animate: !!animate, duration: 0.4 });
  };
  window.addEventListener('resize', function () {
    map.invalidateSize();
    var size = map.getSize();
    if (pendingRegion && size.x && size.y) { map.fitBounds(bounds(pendingRegion), { animate: false }); pendingRegion = null; }
    if (pendingFollow && size.x && size.y) { map.setView(pendingFollow.ll, pendingFollow.z, { animate: false }); pendingFollow = null; }
  });
  post({ type: 'ready' });
})();

/* Offline fallback: draws the campus on a canvas when Leaflet isn't available. Same __update / __setRegion API. */
function offlineMap(post, notice) {
  var host = document.getElementById('map');
  host.innerHTML = '<canvas id="cv"></canvas>';
  notice('Offline map · street tiles unavailable');
  var cv = document.getElementById('cv'), ctx = cv.getContext('2d');
  var dpr = window.devicePixelRatio || 1, W = 0, H = 0;
  var KX = Math.cos(33.21 * Math.PI / 180);
  var view = { lat: 33.2105, lng: -97.1505, span: 0.014 };
  var data = { markers: [], polygons: [], polylines: [] };
  var me = null;
  var tip = null, tipTimer = null;

  function ppd() { return H / view.span; }
  function xy(lat, lng) { var s = ppd(); return [W / 2 + (lng - view.lng) * KX * s, H / 2 - (lat - view.lat) * s]; }
  function ll(x, y) { var s = ppd(); return [view.lat - (y - H / 2) / s, view.lng + (x - W / 2) / (KX * s)]; }
  function pill(x, y, w, h) {
    var r = h / 2;
    ctx.beginPath();
    ctx.moveTo(x + r, y); ctx.lineTo(x + w - r, y); ctx.arc(x + w - r, y + r, r, -Math.PI / 2, Math.PI / 2);
    ctx.lineTo(x + r, y + h); ctx.arc(x + r, y + r, r, Math.PI / 2, Math.PI * 1.5); ctx.closePath();
  }
  function hexA(c, a) {
    var m = /^#([0-9a-f]{6})$/i.exec(c || '');
    if (!m) return c;
    var n = parseInt(m[1], 16);
    return 'rgba(' + (n >> 16) + ',' + ((n >> 8) & 255) + ',' + (n & 255) + ',' + a + ')';
  }
  function draw() {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#E8ECE9'; ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(0,0,0,.05)'; ctx.lineWidth = 1;
    for (var gx = 0; gx < W; gx += 40) { ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, H); ctx.stroke(); }
    for (var gy = 0; gy < H; gy += 40) { ctx.beginPath(); ctx.moveTo(0, gy); ctx.lineTo(W, gy); ctx.stroke(); }
    data.polygons.forEach(function (p) {
      ctx.beginPath();
      p.coordinates.forEach(function (c, i) { var q = xy(c[0], c[1]); if (i) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); });
      ctx.closePath();
      ctx.fillStyle = hexA(p.color, p.fillOpacity == null ? 0.4 : p.fillOpacity); ctx.fill();
      ctx.strokeStyle = p.color; ctx.lineWidth = 2; ctx.stroke();
    });
    data.polylines.forEach(function (l) {
      ctx.beginPath();
      l.coordinates.forEach(function (c, i) { var q = xy(c[0], c[1]); if (i) ctx.lineTo(q[0], q[1]); else ctx.moveTo(q[0], q[1]); });
      ctx.setLineDash(l.dashed ? [8, 6] : []); ctx.strokeStyle = l.color; ctx.lineWidth = l.width || 4;
      ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.stroke(); ctx.setLineDash([]);
    });
    setTimeout(drawMe, 0);
    data.markers.slice().sort(function (a, b) { return (a.zIndex || 0) - (b.zIndex || 0); }).forEach(function (m) {
      var q = xy(m.lat, m.lng), x = q[0], y = q[1];
      if (m.kind === 'bubble') {
        ctx.font = '800 12px -apple-system, Roboto, sans-serif';
        var w = Math.max(30, ctx.measureText(m.label || '').width + 14);
        pill(x - w / 2, y - 12, w, 24); ctx.fillStyle = m.color || '#00853E'; ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
        ctx.fillStyle = '#fff'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(m.label || '', x, y + 0.5);
      } else if (m.kind === 'emoji') {
        ctx.font = '22px sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(m.label || '', x, y);
      } else if (m.kind === 'me') {
        ctx.beginPath(); ctx.arc(x, y, 13, 0, Math.PI * 2); ctx.fillStyle = 'rgba(21,101,192,.25)'; ctx.fill();
        ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.fillStyle = '#1565C0'; ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.stroke();
      } else {
        ctx.beginPath(); ctx.arc(x, y, 7, 0, Math.PI * 2); ctx.fillStyle = m.color || '#00853E'; ctx.fill();
        ctx.strokeStyle = '#fff'; ctx.lineWidth = 2; ctx.stroke();
      }
    });
  }
  function drawMe() {
    if (!me) return;
    var q = xy(me.lat, me.lng), x = q[0], y = q[1];
    var col = me.simulated ? '106,27,154' : '21,101,192';
    if (me.accuracy) {
      var r = me.accuracy * ppd() / 111320;
      ctx.beginPath(); ctx.arc(x, y, r, 0, Math.PI * 2); ctx.fillStyle = 'rgba(' + col + ',.12)'; ctx.fill();
    }
    if (me.heading != null) {
      var a = (me.heading - 90) * Math.PI / 180;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.arc(x, y, 30, a - 0.45, a + 0.45); ctx.closePath();
      ctx.fillStyle = 'rgba(' + col + ',.35)'; ctx.fill();
    }
    ctx.beginPath(); ctx.arc(x, y, 8, 0, Math.PI * 2); ctx.fillStyle = 'rgb(' + col + ')'; ctx.fill();
    ctx.strokeStyle = '#fff'; ctx.lineWidth = 3; ctx.stroke();
  }
  function resize() {
    W = window.innerWidth; H = window.innerHeight;
    cv.width = W * dpr; cv.height = H * dpr; cv.style.width = W + 'px'; cv.style.height = H + 'px';
    draw();
  }
  function showTip(m, x, y) {
    if (!m.title) return;
    if (tip) tip.remove();
    tip = document.createElement('div'); tip.className = 'tip';
    tip.textContent = m.title + (m.subtitle ? ' · ' + m.subtitle : '');
    tip.style.left = x + 'px'; tip.style.top = y + 'px'; document.body.appendChild(tip);
    clearTimeout(tipTimer); tipTimer = setTimeout(function () { if (tip) { tip.remove(); tip = null; } }, 2500);
  }
  function inside(pt, ring) {
    var hit = false;
    for (var i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      var a = ring[i], b = ring[j];
      if ((a[1] > pt[1]) !== (b[1] > pt[1]) && pt[0] < (b[0] - a[0]) * (pt[1] - a[1]) / (b[1] - a[1]) + a[0]) hit = !hit;
    }
    return hit;
  }
  function tap(x, y) {
    var ms = data.markers.slice().sort(function (a, b) { return (b.zIndex || 0) - (a.zIndex || 0); });
    for (var i = 0; i < ms.length; i++) {
      var q = xy(ms[i].lat, ms[i].lng);
      if (Math.abs(q[0] - x) < 20 && Math.abs(q[1] - y) < 16) { showTip(ms[i], q[0], q[1]); post({ type: 'marker', id: ms[i].id }); return; }
    }
    var p = ll(x, y);
    for (var k = 0; k < data.polygons.length; k++) {
      if (inside(p, data.polygons[k].coordinates)) { post({ type: 'polygon', id: data.polygons[k].id }); return; }
    }
  }
  var g = null;
  function pts(e) { return Array.prototype.map.call(e.touches, function (t) { return [t.clientX, t.clientY]; }); }
  cv.addEventListener('touchstart', function (e) {
    e.preventDefault();
    post({ type: 'pan' });
    var p = pts(e);
    g = { p: p, lat: view.lat, lng: view.lng, span: view.span, moved: false, t: Date.now(),
          d: p.length > 1 ? Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]) : 0 };
  }, { passive: false });
  cv.addEventListener('touchmove', function (e) {
    e.preventDefault();
    if (!g) return;
    var p = pts(e);
    if (p.length > 1 && g.p.length > 1) {
      var d = Math.hypot(p[0][0] - p[1][0], p[0][1] - p[1][1]);
      view.span = Math.min(0.2, Math.max(0.0015, g.span * g.d / Math.max(d, 1)));
      g.moved = true;
    } else if (p.length === 1) {
      var dx = p[0][0] - g.p[0][0], dy = p[0][1] - g.p[0][1];
      if (Math.abs(dx) + Math.abs(dy) > 6) g.moved = true;
      var s = H / view.span;
      view.lat = g.lat + dy / s; view.lng = g.lng - dx / (KX * s);
    }
    draw();
  }, { passive: false });
  cv.addEventListener('touchend', function (e) {
    e.preventDefault();
    if (g && !g.moved && g.p.length === 1 && Date.now() - g.t < 400) tap(g.p[0][0], g.p[0][1]);
    if (e.touches.length === 0) g = null;
    else { var p = pts(e); g = { p: p, lat: view.lat, lng: view.lng, span: view.span, moved: true, t: 0, d: 0 }; }
  }, { passive: false });
  cv.addEventListener('click', function (e) { tap(e.clientX, e.clientY); });

  window.__update = function (s) { data = { markers: s.markers || [], polygons: s.polygons || [], polylines: s.polylines || [] }; draw(); drawMe(); };
  window.__me = function (m, followZoom) {
    me = m;
    if (m && followZoom) { view.lat = m.lat; view.lng = m.lng; view.span = 0.012 / Math.pow(2, followZoom - 16); }
    draw(); drawMe();
  };
  window.__center = function (lat, lng, zoom) {
    view.lat = lat; view.lng = lng; view.span = 0.012 / Math.pow(2, (zoom || 17) - 16); draw(); drawMe();
  };
  window.__setRegion = function (r) {
    view.lat = r.latitude; view.lng = r.longitude;
    view.span = Math.max(r.latitudeDelta, r.longitudeDelta * KX * H / Math.max(W, 1));
    draw();
  };
  window.addEventListener('resize', resize);
  resize();
  post({ type: 'ready' });
}
</script></body></html>`;

const PAGE = { html: HTML, baseUrl: BASE_URL };

const CampusMap = forwardRef<CampusMapHandle, Props>(function CampusMap(
  { style, initialRegion, region, markers, polygons, polylines, onPressMarker, onPressPolygon, me, followZoom, onUserPan }, ref,
) {
  const web = useRef<WebView>(null);
  const ready = useRef(false);
  const pendingRegion = useRef<MapRegion | null>(null); // camera moves requested before the page loaded
  const lastSent = useRef('');
  const state = useMemo(
    () => JSON.stringify({ markers: markers ?? [], polygons: polygons ?? [], polylines: polylines ?? [] }),
    [markers, polygons, polylines],
  );
  const regionJson = region ? JSON.stringify(region) : null;

  const run = useCallback((js: string) => { web.current?.injectJavaScript(`${js}; true;`); }, []);

  const push = useCallback(() => {
    if (!ready.current || state === lastSent.current) return;
    lastSent.current = state;
    run(`window.__update(${state})`);
  }, [run, state]);

  useEffect(push, [push]);

  useEffect(() => {
    if (ready.current && regionJson) run(`window.__setRegion(${regionJson}, true)`);
  }, [regionJson, run]);

  // The user's position travels on its own small message (several times a second while navigating)
  const meJson = me ? JSON.stringify({
    lat: +me.lat.toFixed(7), lng: +me.lng.toFixed(7), heading: me.heading == null ? null : Math.round(me.heading),
    accuracy: me.accuracy == null ? null : Math.round(me.accuracy), simulated: !!me.simulated,
  }) : 'null';
  const pushMe = useCallback(() => {
    if (ready.current) run(`window.__me(${meJson}, ${followZoom ?? 0})`);
  }, [meJson, followZoom, run]);
  useEffect(pushMe, [pushMe]);

  useImperativeHandle(ref, () => ({
    animateToRegion: (r, durationMs = 400) => {
      if (!ready.current) {
        pendingRegion.current = r;
        return;
      }
      run(`window.__setRegion(${JSON.stringify(r)}, ${durationMs > 0})`);
    },
    centerOn: (lat, lng, zoom = 17) => {
      if (!ready.current) {
        pendingRegion.current = { latitude: lat, longitude: lng, latitudeDelta: 0.004, longitudeDelta: 0.004 };
        return;
      }
      run(`window.__center(${lat}, ${lng}, ${zoom})`);
    },
  }), [run]);

  const onMessage = (e: WebViewMessageEvent) => {
    let msg: { type: string; id?: string };
    try {
      msg = JSON.parse(e.nativeEvent.data);
    } catch {
      return;
    }
    if (msg.type === 'ready') {
      ready.current = true;
      const first = pendingRegion.current ?? region ?? initialRegion;
      pendingRegion.current = null;
      if (first) run(`window.__setRegion(${JSON.stringify(first)}, false)`);
      lastSent.current = '';
      push();
      pushMe();
    } else if (msg.type === 'pan') {
      onUserPan?.();
    } else if (msg.type === 'marker' && msg.id) {
      onPressMarker?.(msg.id);
    } else if (msg.type === 'polygon' && msg.id) {
      onPressPolygon?.(msg.id);
    }
  };

  return (
    <View style={[styles.wrap, style]}>
      <WebView
        ref={web}
        source={PAGE}
        applicationNameForUserAgent="UNTParkingApp/1.0"
        originWhitelist={['*']}
        onMessage={onMessage}
        style={styles.web}
        javaScriptEnabled
        domStorageEnabled
        // FR-29: reuse Leaflet and map tiles from the WebView cache when there's no connection
        cacheEnabled
        cacheMode="LOAD_CACHE_ELSE_NETWORK"
        scrollEnabled={false}
        bounces={false}
        overScrollMode="never"
        nestedScrollEnabled
        setBuiltInZoomControls={false}
        allowsInlineMediaPlayback
        // the page is reloaded (and 'ready' re-sent) if the WebView process is killed in the background
        onContentProcessDidTerminate={() => { ready.current = false; web.current?.reload(); }}
        onRenderProcessGone={() => { ready.current = false; web.current?.reload(); }}
      />
    </View>
  );
});

export default CampusMap;

const styles = StyleSheet.create({
  wrap: { overflow: 'hidden', backgroundColor: '#E8ECE9' },
  web: { flex: 1, backgroundColor: 'transparent' },
});
