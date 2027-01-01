/* Browser backend for this project's FMOD event banks. */
var PANAudio = globalThis.PANAudio || (globalThis.PANAudio = {
  objects: [null], banks: {}, last: 0, warnings: new Set(), ready: null,
  add: function (object) { this.objects.push(object); return this.objects.length - 1; },
  object: function (id) { return this.objects[Number(id)] || null; },
  result: function (code) {
    this.last = code;
    if (code && code !== 30 && code !== 68 && !this.warnings.has(code)) {
      this.warnings.add(code);
      console.warn('FMOD browser:', code, this.module.ErrorString(code));
    }
    return code;
  },
  boot: function (base) {
    if (this.ready) return this.ready;
    this.ready = (async () => {
      this.module = await FMODModule({
        INITIAL_MEMORY: 256 * 1024 * 1024,
        locateFile: file => new URL(file, new URL(base, location.href)).href,
        print: text => console.log('FMOD:', text),
        printErr: text => console.warn('FMOD:', text)
      });
      const out = {};
      const check = code => { if (code) throw new Error(this.module.ErrorString(code)); };
      check(this.module.Studio_System_Create(out));
      this.system = out.val; this.systemID = this.add(out.val);
      check(this.system.getCoreSystem(out)); this.core = out.val; this.coreID = this.add(out.val);
      check(this.core.setDSPBufferSize(2048, 2));
      const names = ['Master.strings.bank','Master.bank','music.bank','sfx.bank',
        'modded-master.strings.bank','modded-master.bank','modded-music.bank','modded-sfx.bank'];
      for (const name of names) {
        const response = await fetch(new URL('audio/' + name, new URL(base,location.href)));
        if (!response.ok) throw new Error('Could not load audio bank: ' + name);
        const bytes = new Uint8Array(await response.arrayBuffer());
        this.module.FS_createDataFile('/',name,bytes,true,false);
      }
      const resume = () => {
        if (this.resumed) return;
        this.core.mixerSuspend(); this.core.mixerResume(); this.resumed = true;
        console.log('FMOD browser audio unlocked');
      };
      document.addEventListener('pointerdown',resume,{once:true});
      document.addEventListener('keydown',resume,{once:true});
      console.log('FMOD browser ready: eight original sound banks mounted');
      return this;
    })();
    return this.ready;
  },
  invoke: function (action, a) {
    const out = {}, extra = {}, s = this.system, core = this.core;
    const obj = this.object(a[0]);
    switch (action) {
      case 'last': return this.last;
      case 'system': return this.systemID;
      case 'core': return this.coreID;
      case 'init': return this.result(s.initialize(a[0],a[1],a[2],null));
      case 'bank': {
        const name=a[0].replace(/\\/g,'/').split('/').pop();
        if (this.banks[name]) return this.banks[name];
        this.result(s.loadBankFile('/'+name,a[1],out));
        return out.val ? (this.banks[name]=this.add(out.val)) : 0;
      }
      case 'event': this.result(s.getEvent(a[0],out)); return out.val ? this.add(out.val) : 0;
      case 'bus': this.result(s.getBus(a[0],out)); return out.val ? this.add(out.val) : 0;
      case 'dsp': this.result(core.createDSPByType(a[0],out)); return out.val ? this.add(out.val) : 0;
      case 'instance': if (!obj) return 0; this.result(obj.createInstance(out)); return out.val ? this.add(out.val) : 0;
      case 'description': if (!obj) return 0; this.result(obj.getDescription(out)); return out.val ? this.add(out.val) : 0;
      case 'path': if (!obj) return ''; this.result(obj.getPath(out,4096,extra)); return out.val || '';
      case 'valid': return !!obj && obj.isValid();
      case 'get':
        if (!obj) return a[1] === 'getPlaybackState' ? 2 : 0;
        this.result(obj[a[1]](out)); return out.val ?? 0;
      case 'parameter':
        this.result((obj || s).getParameterByName(a[1],out,extra));
        return {value:out.val || 0,final_value:extra.val || 0};
      case 'call': if (!obj) return this.result(30); return this.result(obj[a[1]](...a[2]));
      case 'systemcall':
        if(a[0]==='setListenerAttributes' && a[1].length===2) a[1].push(null);
        return this.result(s[a[0]](...a[1]));
      case 'channelgroup':
        if (!obj) return 0; this.result(obj.getChannelGroup(out)); return out.val ? this.add(out.val) : 0;
      case 'adddsp': if (!obj) return this.result(30); return this.result(obj.addDSP(a[1],this.object(a[2])));
      case 'advanced':
        const settings = new this.module.ADVANCEDSETTINGS();
        const names={max_mpeg_codecs:'maxMPEGCodecs',max_adpcm_codecs:'maxADPCMCodecs',max_xma_codecs:'maxXMACodecs',max_vorbis_codecs:'maxVorbisCodecs',max_at9_codecs:'maxAT9Codecs',max_fadpcm_codecs:'maxFADPCMCodecs',max_opus_codecs:'maxOpusCodecs',asio_num_channels:'ASIONumChannels',vol0_virtual_vol:'vol0virtualvol',default_decode_buffer_size:'defaultDecodeBufferSize',profile_port:'profilePort',geometry_max_fade_time:'geometryMaxFadeTime',distance_filter_center_freq:'distanceFilterCenterFreq',reverb_3d_instance:'reverb3Dinstance',dsp_buffer_pool_size:'DSPBufferPoolSize',resampler_method:'resamplerMethod',random_seed:'randomSeed',max_convolution_threads:'maxConvolutionThreads'};
        for(const key in names) if(a[0][key]!==undefined)settings[names[key]]=a[0][key];
        return this.result(core.setAdvancedSettings(settings));
      case 'callback':
        // This export's obj_music async callback exits immediately. Keep playback independent of disabled notifications.
        return this.result(68);
      case 'fft': {
        const result = obj ? obj.getParameterData(a[1],out,extra,0) : 30;
        if (result || !out.val) {
          // FMOD's browser binding does not expose DSP parameter blobs. Analyze its real output graph instead.
          const source=this.module.mWorkletNode || this.module._as_script_node;
          const context=this.module.mContext || this.module.context;
          if(!this.analyser && source && context) {
            this.analyser=context.createAnalyser();this.analyser.fftSize=32;
            source.connect(this.analyser);this.spectrumData=new Float32Array(16);
          }
          if(!this.analyser) return {length:0,channels:0,spectrum:[]};
          this.analyser.getFloatFrequencyData(this.spectrumData);
          const spectrum=Array.from({length:8},(_,i)=>Math.pow(10,this.spectrumData[i*2]/20));
          return {length:16,channels:1,spectrum};
        }
        const pointer = typeof out.val === 'number' ? out.val : out.val.ptr;
        if (!pointer) return {length:0,channels:0,spectrum:[]};
        const heap = this.module.HEAP32, floats = this.module.HEAPF32;
        const length=heap[pointer>>2], channels=heap[(pointer+4)>>2], spectrum=[];
        for(let channel=0;channel<channels;channel++) {
          const data=heap[(pointer+8+channel*4)>>2]>>2;
          for(let i=0;i<length/2;i++) spectrum.push(floats[data+i]);
        }
        return {length,channels,spectrum};
      }
      case 'update': return this.result(s.update());
      case 'shutdown': return this.result(s.release());
      default: throw new Error('Unknown browser audio operation: '+action);
    }
  }
});
function pan_audio_call(action, args) { return JSON.stringify(PANAudio.invoke(action,JSON.parse(args))); }
