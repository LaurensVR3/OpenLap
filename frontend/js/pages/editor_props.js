/**
 * editor_props.js — The type-specific part of the Overlay editor's gauge
 * properties panel: the HTML for a gauge's own settings (channel, colours,
 * Info fields, image, track map, Video source, Multi-Line channels...) and
 * the events that apply them.
 *
 * The editor (pages/editor.js) owns the layout and the preview; it passes
 * what this needs as *ctx*:
 *   colours, livePort, liveSession, trackMapGeometry (get/set),
 *   allChannelOptions(), channelLabel(ch), loadVideoLayers(),
 *   rebuildGaugeCanvases(), saveLayout(), updatePropPanel().
 */
globalThis.EditorGaugeProps = (() => {
  function _esc(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;')
      .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }


  const _INFO_FIELDS_ALL = [
    { key: 'track',    label: 'Track' },
    { key: 'datetime', label: 'Date / Time' },
    { key: 'vehicle',  label: 'Vehicle' },
    { key: 'session',  label: 'Session' },
    { key: 'weather',  label: 'Weather' },
    { key: 'wind',     label: 'Wind' },
  ];

  function build(g, ctx) {
    if (g.type === 'Video') {
      const src = g.video_source || 'camera';
      return `
        <div class="form-row" style="margin-top:6px">
          <span class="form-label">Shows</span>
          <select id="prop-video-source" style="flex:1">
            <option value="camera" ${src === 'camera' ? 'selected' : ''}>Second camera (set in the Data tab)</option>
            <option value="reference" ${src === 'reference' ? 'selected' : ''}>Reference lap video</option>
          </select>
        </div>
        <div style="font-size:9px;color:var(--text3);margin-top:4px">
          ${src === 'reference'
            ? 'Plays the reference lap’s own video from its start line, beside this lap. Set the reference in the toolbar.'
            : 'Another camera’s recording of this session, synced by its audio.'}
        </div>`;
    }
    if (g.type === 'Info') {
      const sel = g.selected_fields || ['track','datetime','vehicle','weather','wind'];
      const ov  = g.info_overrides  || {};
      return `
        <div style="border-top:1px solid var(--border);padding-top:8px;margin-top:4px;">
          <div style="font-size:9px;color:var(--text3);margin-bottom:6px;
                      text-transform:uppercase;letter-spacing:0.04em;">Fields &amp; Overrides</div>
          ${_INFO_FIELDS_ALL.map(f => `
            <div style="display:flex;align-items:center;gap:5px;margin-bottom:5px;">
              <input type="checkbox" class="info-field-chk" data-field="${f.key}"
                     ${sel.includes(f.key) ? 'checked' : ''}
                     style="flex-shrink:0;margin:0;">
              <span style="font-size:10px;color:var(--text2);width:65px;flex-shrink:0">${f.label}</span>
              <input type="text" class="info-ov-input" data-field="${f.key}"
                     value="${_esc(ov[f.key] || '')}" placeholder="from session"
                     style="flex:1;font-size:9px;font-family:var(--mono);min-width:0;">
            </div>
          `).join('')}
        </div>`;
    }

    if (g.type === 'Scoreboard') {
      const LAP_INFO_ROWS = [
        { key: 'lap',     label: 'Lap #' },
        { key: 'best',    label: 'Best' },
        { key: 'current', label: 'Current' },
        { key: 'delta',   label: 'Delta' },
      ];
      const sel = g.selected_fields || ['lap','best','current','delta'];
      return `
        <div style="border-top:1px solid var(--border);padding-top:8px;margin-top:4px;">
          <div style="font-size:9px;color:var(--text3);margin-bottom:6px;
                      text-transform:uppercase;letter-spacing:0.04em;">Rows to show</div>
          ${LAP_INFO_ROWS.map(f => `
            <div style="display:flex;align-items:center;gap:6px;margin-bottom:5px;">
              <input type="checkbox" class="lapinfo-field-chk" data-field="${f.key}"
                     ${sel.includes(f.key) ? 'checked' : ''}
                     style="flex-shrink:0;margin:0;">
              <span style="font-size:10px;color:var(--text2);">${f.label}</span>
            </div>
          `).join('')}
        </div>`;
    }

    if (g.type === 'Image') {
      const path    = g.image_path || '';
      const opacity = Math.round((g.opacity ?? 1.0) * 100);
      const fit     = g.fit || 'contain';
      return `
        <div style="border-top:1px solid var(--border);padding-top:8px;margin-top:4px;">
          <div style="font-size:9px;color:var(--text3);margin-bottom:6px;
                      text-transform:uppercase;letter-spacing:0.04em;">Image File</div>
          <div style="display:flex;gap:4px;align-items:center;">
            <input type="text" id="img-path-inp" class="input-field"
                   value="${_esc(path)}" placeholder="C:\\path\\to\\logo.png"
                   style="flex:1;font-size:9px;font-family:var(--mono);min-width:0;">
            <button class="btn btn-sm" id="img-browse-btn" style="flex-shrink:0;">Browse</button>
          </div>
          <div style="display:flex;gap:8px;align-items:center;margin-top:8px;">
            <label style="font-size:9px;color:var(--text2);white-space:nowrap;">Opacity</label>
            <input type="range" id="img-opacity" min="0" max="100" value="${opacity}"
                   style="flex:1;">
            <span id="img-opacity-val" style="font-size:9px;color:var(--text);width:28px;text-align:right;">${opacity}%</span>
          </div>
          <div style="display:flex;gap:8px;align-items:center;margin-top:6px;">
            <label style="font-size:9px;color:var(--text2);white-space:nowrap;">Fit</label>
            <select id="img-fit" style="flex:1;font-size:10px;">
              <option value="contain" ${fit==='contain'?'selected':''}>Contain (letterbox)</option>
              <option value="cover"   ${fit==='cover'  ?'selected':''}>Cover (crop)</option>
              <option value="stretch" ${fit==='stretch'?'selected':''}>Stretch</option>
            </select>
          </div>
          <div style="font-size:9px;color:var(--text3);margin-top:5px;">PNG with alpha recommended.</div>
        </div>`;
    }

    if (g.type === 'Circuit' || g.type === 'Zoomed') {
      const osmEnabled = g.track_map_enabled !== false;
      const radius     = g.zoom_radius_m ?? 150;
      const showRef    = g.show_ref !== false;
      const zoomedHtml = g.type === 'Zoomed' ? `
        <div style="border-top:1px solid var(--border);padding-top:8px;margin-top:4px;">
          <div style="font-size:9px;color:var(--text3);margin-bottom:6px;
                      text-transform:uppercase;letter-spacing:0.04em;">Zoom Settings</div>
          <div class="form-row">
            <span class="form-label">Radius&nbsp;(m)</span>
            <input type="number" id="map-radius" value="${radius}"
                   min="10" max="5000" step="10"
                   style="width:70px;font-variant-numeric:tabular-nums;">
          </div>
          <div class="form-row" style="margin-top:6px;">
            <span class="form-label">Show ref lap</span>
            <input type="checkbox" id="map-show-ref" ${showRef ? 'checked' : ''}>
          </div>
          <div style="font-size:9px;color:var(--text3);margin-top:5px;">
            Reference lap trace shown in purple.<br>
            Ref GPS loaded when a ref lap is set.
          </div>
        </div>` : '';
      return `
        <div style="border-top:1px solid var(--border);padding-top:8px;margin-top:4px;">
          <div style="font-size:9px;color:var(--text3);margin-bottom:6px;
                      text-transform:uppercase;letter-spacing:0.04em;">Circuit Outline (OSM)</div>
          <div class="form-row">
            <span class="form-label">Show outline</span>
            <input type="checkbox" id="map-osm-enabled" ${osmEnabled ? 'checked' : ''}>
          </div>
          <button class="btn btn-sm" id="map-osm-configure"
                  style="width:100%;margin-top:6px;font-size:10px;">
            Configure Track Map
          </button>
          <div id="map-osm-status" style="font-size:9px;color:var(--text3);margin-top:5px;line-height:1.4;"></div>
          <div id="map-osm-picker" style="display:none;margin-top:8px;"></div>
        </div>
        ${zoomedHtml}`;
    }

    if (g.type === 'Multi-Line') {
      const keys = g.multi_channels || ['speed', 'gforce_lat'];
      const opts = ctx.allChannelOptions().map(o =>
        `<option value="${_esc(o.value)}">${_esc(o.label)}</option>`).join('');
      return `
        <div style="border-top:1px solid var(--border);padding-top:8px;margin-top:4px;">
          <div style="font-size:9px;color:var(--text3);margin-bottom:6px;
                      text-transform:uppercase;letter-spacing:0.04em;">Channels</div>
          <div id="multi-ch-list">
            ${keys.map((ch, i) => {
              const lbl = ctx.channelLabel(ch);
              return `<div style="display:flex;align-items:center;gap:4px;margin-bottom:4px;min-width:0;">
                <div style="width:10px;height:10px;border-radius:2px;flex-shrink:0;
                            background:${ctx.colours[i % ctx.colours.length]}"></div>
                <span style="flex:1;min-width:0;font-size:10px;color:var(--text);
                             overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"
                      title="${_esc(lbl)}">${_esc(lbl)}</span>
                <button class="btn btn-sm multi-rm-btn" data-mch="${_esc(ch)}"
                        style="flex-shrink:0;padding:1px 6px;color:var(--err);border-color:var(--err);">✕</button>
              </div>`;
            }).join('')}
          </div>
          <div style="margin-top:6px;">
            <select id="multi-add-sel" style="width:100%;max-width:100%;font-size:10px;box-sizing:border-box;">${opts}</select>
            <button class="btn btn-sm" id="multi-add-btn" style="width:100%;margin-top:4px;">+ Add</button>
          </div>
        </div>`;
    }

    return '';
  }

  function bind(panel, g, ctx) {
    if (g.type === 'Video') {
      panel.querySelector('#prop-video-source')?.addEventListener('change', e => {
        g.video_source = e.target.value;
        ctx.saveLayout();
        ctx.updatePropPanel();
        ctx.loadVideoLayers();
      });
      return;
    }
    if (g.type === 'Image') {
      const inp       = panel.querySelector('#img-path-inp');
      const browseBtn = panel.querySelector('#img-browse-btn');
      const opSlider  = panel.querySelector('#img-opacity');
      const opVal     = panel.querySelector('#img-opacity-val');
      const fitSel    = panel.querySelector('#img-fit');

      const _applyPath = (path) => {
        // Clear cached image so the new path loads fresh
        if (ctx.livePort && g.image_path) {
          const oldUrl = `http://127.0.0.1:${ctx.livePort}/?f=${encodeURIComponent(g.image_path)}`;
          GaugeImage.clearCache(oldUrl);
        }
        g.image_path = path;
        ctx.rebuildGaugeCanvases();
        ctx.saveLayout();
      };

      inp?.addEventListener('change', () => _applyPath(inp.value.trim()));

      browseBtn?.addEventListener('click', async () => {
        const path = await API.openFileDialog(
          ['Image Files (*.png *.jpg *.jpeg *.webp *.bmp)'],
          inp?.value || ''
        );
        if (path) { inp.value = path; _applyPath(path); }
      });

      opSlider?.addEventListener('input', () => {
        const pct = parseInt(opSlider.value);
        if (opVal) opVal.textContent = pct + '%';
        g.opacity = pct / 100;
        ctx.rebuildGaugeCanvases();
        ctx.saveLayout();
      });

      fitSel?.addEventListener('change', () => {
        g.fit = fitSel.value;
        ctx.rebuildGaugeCanvases();
        ctx.saveLayout();
      });
    }

    if (g.type === 'Circuit' || g.type === 'Zoomed') {
      panel.querySelector('#map-osm-enabled')?.addEventListener('change', e => {
        g.track_map_enabled = e.target.checked;
        ctx.rebuildGaugeCanvases();
        ctx.saveLayout();
      });

      panel.querySelector('#map-osm-configure')?.addEventListener('click', async () => {
        const picker   = panel.querySelector('#map-osm-picker');
        const statusEl = panel.querySelector('#map-osm-status');
        if (!picker) return;

        const csvPath = ctx.liveSession?.csv_path;
        if (!csvPath) {
          if (statusEl) statusEl.textContent = 'Load a session in the editor first.';
          return;
        }

        // Toggle: if already open, close
        if (picker.style.display !== 'none') {
          picker.style.display = 'none';
          return;
        }

        picker.style.display = 'block';
        picker.innerHTML = '<div style="font-size:9px;color:var(--text3);">Searching OSM…</div>';

        try {
          const result = await API.getTrackMapCandidates(csvPath);
          const { candidates, selected_osm_id, auto_osm_id, track_key } = result;

          if (!candidates.length) {
            picker.innerHTML = `<div style="font-size:9px;color:var(--text3);">
              No motor racing circuits found nearby in OpenStreetMap.<br>
              Make sure your track has <em>leisure=track + sport=motor_racing</em> tags.
            </div>`;
            if (statusEl) statusEl.textContent = 'No OSM circuits found nearby.';
            return;
          }

          const currentId = selected_osm_id || auto_osm_id;
          const rows = candidates.map(c => {
            const isSelected = c.osm_id === currentId;
            const isAuto     = c.osm_id === auto_osm_id && !selected_osm_id;
            const distKm     = (c.centroid_dist_m / 1000).toFixed(1);
            const badge      = isAuto && !selected_osm_id
              ? '<span style="background:#2255aa;color:#fff;border-radius:2px;padding:0 3px;font-size:8px;margin-left:4px;">auto</span>'
              : '';
            return `<div class="osm-cand-row" data-osm-id="${_esc(c.osm_id)}"
                style="padding:5px 7px;border-radius:4px;cursor:pointer;margin-bottom:2px;font-size:10px;
                       background:${isSelected ? 'var(--acc)' : 'var(--bg2)'};
                       color:${isSelected ? '#fff' : 'var(--text)'};
                       border:1px solid ${isSelected ? 'var(--acc)' : 'var(--border)'};">
              ${_esc(c.name)}${badge}
              <span style="float:right;font-size:8px;opacity:0.6;">${distKm} km</span>
            </div>`;
          }).join('');

          const clearRow = selected_osm_id
            ? `<div class="osm-cand-row" data-osm-id=""
                style="padding:5px 7px;border-radius:4px;cursor:pointer;margin-bottom:2px;font-size:10px;
                       background:var(--bg2);color:var(--text3);border:1px solid var(--border);">
                Auto-detect (clear manual selection)
              </div>`
            : '';

          picker.innerHTML = `
            <div style="font-size:9px;color:var(--text3);margin-bottom:5px;">
              Circuits found near this track · click to select:
            </div>
            ${clearRow}${rows}`;

          picker.querySelectorAll('.osm-cand-row').forEach(row => {
            row.addEventListener('click', async () => {
              const osmId = row.dataset.osmId;
              await API.setTrackMapSelection(track_key, osmId);
              // Refresh preview geometry
              ctx.trackMapGeometry = null;
              API.getTrackMapGeometry(csvPath).then(geom => {
                ctx.trackMapGeometry = (geom && geom.lats && geom.lats.length) ? geom : null;
                ctx.rebuildGaugeCanvases();
              }).catch(() => {});
              // Update UI: re-open picker to show new selection
              const name = candidates.find(c => c.osm_id === osmId)?.name || 'Auto';
              if (statusEl) statusEl.textContent = osmId ? `Using: ${name}` : 'Auto-detect';
              picker.style.display = 'none';
              ctx.rebuildGaugeCanvases();
            });
          });

          // Show current selection in status
          if (statusEl) {
            const selName = candidates.find(c => c.osm_id === currentId)?.name;
            statusEl.textContent = selected_osm_id
              ? `Using: ${selName || selected_osm_id}`
              : (auto_osm_id
                  ? `Auto: ${candidates.find(c => c.osm_id === auto_osm_id)?.name || auto_osm_id}`
                  : 'No circuit found nearby.');
          }
        } catch (err) {
          picker.innerHTML = `<div style="font-size:9px;color:var(--err);">Failed: ${_esc(err.message || err)}</div>`;
        }
      });

      if (g.type === 'Zoomed') {
        panel.querySelector('#map-radius')?.addEventListener('change', e => {
          g.zoom_radius_m = Math.max(10, Math.min(5000, parseInt(e.target.value) || 150));
          ctx.rebuildGaugeCanvases();
          ctx.saveLayout();
        });
        panel.querySelector('#map-show-ref')?.addEventListener('change', e => {
          g.show_ref = e.target.checked;
          ctx.rebuildGaugeCanvases();
          ctx.saveLayout();
        });
      }
    }

    if (g.type === 'Scoreboard') {
      panel.querySelectorAll('.lapinfo-field-chk').forEach(chk => {
        chk.addEventListener('change', () => {
          const checked = [...panel.querySelectorAll('.lapinfo-field-chk')]
            .filter(c => c.checked).map(c => c.dataset.field);
          g.selected_fields = checked;
          ctx.rebuildGaugeCanvases();
          ctx.saveLayout();
        });
      });
    }

    if (g.type === 'Info') {
      panel.querySelectorAll('.info-field-chk').forEach(chk => {
        chk.addEventListener('change', () => {
          const checked = [...panel.querySelectorAll('.info-field-chk')]
            .filter(c => c.checked).map(c => c.dataset.field);
          g.selected_fields = checked;
          ctx.rebuildGaugeCanvases();
          ctx.saveLayout();
        });
      });

      panel.querySelectorAll('.info-ov-input').forEach(inp => {
        inp.addEventListener('change', () => {
          if (!g.info_overrides) g.info_overrides = {};
          const val = inp.value.trim();
          if (val) g.info_overrides[inp.dataset.field] = val;
          else     delete g.info_overrides[inp.dataset.field];
          ctx.rebuildGaugeCanvases();
          ctx.saveLayout();
        });
      });
    }

    if (g.type === 'Multi-Line') {
      const _rebuildMulti = () => {
        // Rebuild just the channel list DOM (no full prop panel refresh)
        const listEl = panel.querySelector('#multi-ch-list');
        if (!listEl) return;
        const keys = g.multi_channels || [];
        listEl.innerHTML = keys.map((ch, i) => {
          const lbl = ctx.channelLabel(ch);
          return `<div style="display:flex;align-items:center;gap:4px;margin-bottom:4px;min-width:0;">
            <div style="width:10px;height:10px;border-radius:2px;flex-shrink:0;
                        background:${ctx.colours[i % ctx.colours.length]}"></div>
            <span style="flex:1;min-width:0;font-size:10px;color:var(--text);
                         overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"
                  title="${_esc(lbl)}">${_esc(lbl)}</span>
            <button class="btn btn-sm multi-rm-btn" data-mch="${_esc(ch)}"
                    style="flex-shrink:0;padding:1px 6px;color:var(--err);border-color:var(--err);">✕</button>
          </div>`;
        }).join('');
        listEl.querySelectorAll('.multi-rm-btn').forEach(btn => {
          btn.addEventListener('click', () => {
            const ch = btn.dataset.mch;
            g.multi_channels = (g.multi_channels || []).filter(c => c !== ch);
            _rebuildMulti();
            ctx.rebuildGaugeCanvases();
            ctx.saveLayout();
          });
        });
      };

      // Wire existing remove buttons
      panel.querySelectorAll('.multi-rm-btn').forEach(btn => {
        btn.addEventListener('click', () => {
          const ch = btn.dataset.mch;
          g.multi_channels = (g.multi_channels || []).filter(c => c !== ch);
          _rebuildMulti();
          ctx.rebuildGaugeCanvases();
          ctx.saveLayout();
        });
      });

      panel.querySelector('#multi-add-btn')?.addEventListener('click', () => {
        const sel = panel.querySelector('#multi-add-sel');
        const ch  = sel?.value;
        if (!ch) return;
        if (!g.multi_channels) g.multi_channels = [];
        if (!g.multi_channels.includes(ch)) {
          g.multi_channels.push(ch);
          _rebuildMulti();
          ctx.rebuildGaugeCanvases();
          ctx.saveLayout();
        }
      });
    }
  }

  return { build, bind };
})();
