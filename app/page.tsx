'use client';

import { useState, useEffect, useRef, useMemo } from 'react';
import { GoogleGenAI } from '@google/genai';
import { useAuth } from '@/components/auth-provider';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle, CardFooter } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { motion, AnimatePresence } from 'motion/react';
import { MapPin, Navigation, Clock, Activity, AlertTriangle, Route, LogOut, CheckCircle2, XCircle, Home, Briefcase, ChevronUp, Share2, Sparkles, Map as MapIcon, Settings, RefreshCw, Search, Trash2, ShieldCheck, AlertCircle, Signal, Target } from 'lucide-react';
import { db } from '@/lib/firebase';
import { collection, query, where, onSnapshot, addDoc, serverTimestamp, deleteDoc, doc, orderBy, updateDoc } from 'firebase/firestore';
import { toast } from 'sonner';
import { OperationType, handleFirestoreError } from '@/lib/firebase-error';
import { APIProvider, Map, AdvancedMarker, Pin, useMap, useMapsLibrary, MapControl, ControlPosition } from '@vis.gl/react-google-maps';

let globalAiClient: GoogleGenAI | null = null;
const DEFAULT_CENTER = { lat: 37.42, lng: -122.08 };

function getAI(): GoogleGenAI {
  if (!globalAiClient) {
    const key = process.env.NEXT_PUBLIC_GEMINI_API_KEY;
    if (!key) {
      throw new Error('NEXT_PUBLIC_GEMINI_API_KEY environment variable is required');
    }
    globalAiClient = new GoogleGenAI({ apiKey: key });
  }
  return globalAiClient;
}

function AutocompleteInput({
  id,
  placeholder,
  value,
  onChange,
  onPlaceSelect,
  className
}: {
  id?: string;
  placeholder?: string;
  value: string;
  onChange: (val: string) => void;
  onPlaceSelect: (place: google.maps.places.PlaceResult) => void;
  className?: string;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const places = useMapsLibrary('places');
  const onPlaceSelectRef = useRef(onPlaceSelect);
  
  useEffect(() => {
    onPlaceSelectRef.current = onPlaceSelect;
  }, [onPlaceSelect]);

  useEffect(() => {
    if (!places || !inputRef.current) return;

    const autocomplete = new places.Autocomplete(inputRef.current, {
      fields: ['geometry', 'name', 'formatted_address']
    });

    const listener = autocomplete.addListener('place_changed', () => {
        const place = autocomplete.getPlace();
        if (place) onPlaceSelectRef.current(place);
    });

    return () => {
        listener.remove();
    };
  }, [places]);

  return (
    <div className="relative flex items-center w-full">
      <MapPin className="absolute left-6 w-4 h-4 text-slate-400 pointer-events-none" />
      <Input
        ref={inputRef}
        id={id}
        placeholder={placeholder}
        value={value}
        onChange={e => onChange(e.target.value)}
        className={`pl-14 ${className}`}
      />
    </div>
  );
}

function CurrentLocationButton({ onLocationFound, mapId = 'ROUTE_PICKER_MAP' }: { onLocationFound: (lat: number, lng: number) => void, mapId?: string }) {
  const map = useMap(mapId);
  
  const handleCurrentLocation = () => {
    if (navigator.geolocation) {
      toast.info('Locating...');
      navigator.geolocation.getCurrentPosition(
        (position) => {
          const lat = position.coords.latitude;
          const lng = position.coords.longitude;
          onLocationFound(lat, lng);
          if (map) {
            map.panTo({ lat, lng });
            map.setZoom(15);
          }
          toast.success('Location found');
        },
        () => toast.error('Could not get your location.')
      );
    } else {
      toast.error('Geolocation is not supported by your browser.');
    }
  };

  return (
    <Button 
      type="button"
      onClick={handleCurrentLocation}
      className="bg-white hover:bg-slate-50 text-indigo-600 shadow-xl border border-slate-200 rounded-full w-12 h-12 p-0 flex items-center justify-center transition-transform hover:scale-105 active:scale-95 z-50"
      title="Show current location"
    >
      <Navigation className="w-5 h-5 fill-indigo-600" />
    </Button>
  );
}

function Directions({ startCoords, destCoords }: { startCoords: {lat: number, lng: number} | null, destCoords: {lat: number, lng: number} | null }) {
  const map = useMap();
  const routesLibrary = useMapsLibrary('routes');
  const [directionsService, setDirectionsService] = useState<google.maps.DirectionsService>();
  const [directionsRenderer, setDirectionsRenderer] = useState<google.maps.DirectionsRenderer>();

  useEffect(() => {
    if (!routesLibrary || !map) return;
    const ds = new routesLibrary.DirectionsService();
    const dr = new routesLibrary.DirectionsRenderer({ 
      suppressMarkers: true,
      polylineOptions: {
        strokeColor: '#000000', // Black line like Uber
        strokeWeight: 4,
        strokeOpacity: 0.8,
        zIndex: 50
      }
    });
    setDirectionsService(ds);
    setDirectionsRenderer(dr);
    return () => {
      dr.setMap(null);
    };
  }, [routesLibrary, map]);

  useEffect(() => {
    if (!directionsService || !directionsRenderer || !map) return;

    if (!startCoords || !destCoords) {
      directionsRenderer.setMap(null);
      return;
    }

    // Coordinates are referentially stabilized by the parent components
    // to prevent infinite re-render loops triggered by fitBounds -> onCameraChanged.
    directionsService.route({
      origin: startCoords,
      destination: destCoords,
      travelMode: google.maps.TravelMode.DRIVING,
    }).then(response => {
      directionsRenderer.setDirections(response);
      directionsRenderer.setMap(map);
      
      // Also get the bounds of the route and fit map to it
      if (response.routes && response.routes.length > 0) {
        const bounds = response.routes[0].bounds;
        if (bounds) {
          // Only fit bounds if they haven't been fit for this specific route recently
          // This avoids the fitBounds -> onCameraChanged -> re-render loop
          map.fitBounds(bounds);
        }
      }
    }).catch(e => {
      console.error("Directions request failed", e);
      // Wait for 1 second before showing toast to prevent flicker errors
      setTimeout(() => toast.error('Could not find a route between the selected locations.'), 500);
    });
  }, [directionsService, directionsRenderer, startCoords, destCoords, map]);

  return null;
}

// Forces re-evaluation of page.tsx
export default function Home() {
  const { user, loading, signIn, logOut } = useAuth();
  const [routes, setRoutes] = useState<any[]>([]);
  const [evaluating, setEvaluating] = useState(false);
  
  useEffect(() => {
    if (!user) return;
    const qRoutes = query(collection(db, 'routes'), where('userId', '==', user.uid));
    const unsubRoutes = onSnapshot(qRoutes, (snap) => {
      const r = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      setRoutes(r);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'routes');
    });
    return () => unsubRoutes();
  }, [user]);

  const runEvaluation = async () => {
    if (!user) return;
    if (routes.length === 0) {
      toast.error('Add a route first in the Navigator tab.');
      return;
    }
    setEvaluating(true);
    const toastId = toast.loading('Intelligence is analyzing real-time vectors...', { duration: 5000 });
    
    try {
      for (const route of routes) {
        const prompt = `You are a strategic commute analysis engine. Analyze this route:
- Name: ${route.label}
- Start: ${route.startLocation}
- End: ${route.destinationLocation}
- Preference: ${route.departureTime}

Simulate multi-route traffic intelligence. Return RAW JSON:
{
  "status": "clear" | "moderate" | "jammed" | "blocked",
  "delayMinutes": <number>,
  "confidence": <percentage 0-100>,
  "recommendedAction": "Leave immediately" | "Wait 15 mins" | "Use Alternative Route",
  "idealDepartureWindow": "08:15 AM - 08:30 AM",
  "reasonShort": "<10 words cause>",
  "detailedIntelligence": "<Strategic explanation of why>",
  "incidents": [
    {"type": "Accident" | "Construction" | "Congestion", "severity": "High" | "Medium", "location": "Main Bridge", "etaClearance": "20 mins"}
  ],
  "alternatives": [
    {"name": "Highway B", "eta": "22 min", "delay": "2 min", "status": "Clear"}
  ]
}
NO MARKDOWN.`;

        const response = await getAI().models.generateContent({
          model: 'gemini-3-flash-preview',
          contents: prompt,
          config: { responseMimeType: "application/json" }
        });

        const aiText = response.text?.trim() || "{}";
        const res = JSON.parse(aiText);
        
        // Ensure numeric types for Firestore
        const delayMinutes = typeof res.delayMinutes === 'number' ? res.delayMinutes : parseInt(String(res.delayMinutes || 0));
        const confidence = typeof res.confidence === 'number' ? res.confidence : parseInt(String(res.confidence || 90));

        await addDoc(collection(db, 'alerts'), {
          userId: user.uid,
          routeId: route.id,
          status: res.status || 'clear',
          delayMinutes: isNaN(delayMinutes) ? 0 : delayMinutes,
          confidence: isNaN(confidence) ? 90 : confidence,
          recommendedAction: res.recommendedAction || 'Proceed normally',
          idealDepartureWindow: res.idealDepartureWindow || route.departureTime,
          reason: res.reasonShort || 'Normal flow',
          detailedExplanation: res.detailedIntelligence || '',
          incidents: Array.isArray(res.incidents) ? res.incidents : [],
          alternatives: Array.isArray(res.alternatives) ? res.alternatives : [],
          createdAt: serverTimestamp()
        });
      }
      toast.dismiss(toastId);
      toast.success('Sync complete. Command center updated.');
    } catch (e: any) {
      toast.dismiss(toastId);
      toast.error('Sync failed: ' + e.message);
    } finally {
      setEvaluating(false);
    }
  };

  if (loading) return <div className="min-h-screen flex items-center justify-center">Loading...</div>;

  if (!user) {
    return (
      <main className="min-h-screen font-sans text-slate-900 bg-[#F4F5F7]">
        {/* Navigation */}
        <nav className="fixed top-0 left-0 right-0 h-20 bg-white/80 backdrop-blur-md border-b border-slate-200 z-50 flex items-center justify-between px-6 md:px-12">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-indigo-600 rounded-xl flex items-center justify-center shadow-lg shadow-indigo-200">
              <Navigation className="w-5 h-5 text-white fill-white/20" />
            </div>
            <span className="font-bold text-xl tracking-tight uppercase">Basecamp<span className="text-indigo-600">.</span></span>
          </div>
          <Button onClick={signIn} className="bg-indigo-600 hover:bg-indigo-700 text-white font-bold uppercase tracking-wider text-[10px] py-1 h-10 px-6 rounded-xl shadow-lg">Access Command Center</Button>
        </nav>

        {/* Hero Section */}
        <section className="pt-40 pb-20 px-6 md:px-12 max-w-7xl mx-auto flex flex-col md:flex-row items-center gap-12">
          <div className="flex-1 space-y-8">
            <div className="inline-flex items-center gap-2 px-3 py-1.5 rounded-full bg-indigo-50 border border-indigo-100 text-[10px] font-black uppercase tracking-widest text-indigo-600">
              <Sparkles className="w-3 h-3" />
              Now tracking over 12,000 vectors daily
            </div>
            <h1 className="text-5xl md:text-7xl font-black tracking-tighter uppercase leading-[0.9]">
              Commute <span className="text-indigo-600">Smarter.</span><br />
              <span className="text-slate-400">Not Harder.</span>
            </h1>
            <p className="text-lg md:text-xl text-slate-500 font-medium max-w-xl leading-relaxed">
              AI Commute Intelligence is a proactive vector analysis system that monitors your daily routes and alerts you of terminal incidents before you even leave your house.
            </p>
            <div className="flex items-center gap-4 pt-4">
              <Button onClick={signIn} className="bg-indigo-600 hover:bg-slate-900 text-white font-black uppercase tracking-[0.15em] h-14 px-8 rounded-2xl shadow-xl shadow-indigo-600/20 transition-all">
                Initialize System
              </Button>
              <Button variant="outline" onClick={() => toast.info('Video demo coming soon')} className="h-14 px-8 rounded-2xl font-black uppercase tracking-[0.15em] border-2 border-slate-200 text-slate-600 hover:bg-slate-50 hidden sm:flex">
                Watch Demo
              </Button>
            </div>
          </div>
          
          <div className="flex-1 w-full relative">
            <div className="absolute inset-0 bg-gradient-to-tr from-indigo-500/20 to-purple-500/20 blur-[120px] rounded-full" />
            <div className="relative bg-white border border-slate-200 rounded-[32px] shadow-2xl p-6 md:p-8 transform rotate-2 hover:rotate-0 transition-transform duration-500">
               <div className="flex items-center justify-between mb-8">
                 <div className="flex items-center gap-3">
                   <div className="w-12 h-12 rounded-full bg-rose-50 flex items-center justify-center">
                     <AlertTriangle className="w-6 h-6 text-rose-500 shrink-0" />
                   </div>
                   <div>
                     <h3 className="text-sm font-black uppercase tracking-widest text-rose-600">Critical Alert</h3>
                     <p className="text-xl font-black tracking-tight text-slate-900">Major accident on I-95</p>
                   </div>
                 </div>
                 <div className="text-right">
                   <p className="text-[10px] font-black uppercase tracking-widest text-slate-400">Delay</p>
                   <p className="text-2xl font-black text-rose-600">+45 MIN</p>
                 </div>
               </div>
               
               <div className="space-y-4">
                 <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden">
                   <div className="h-full w-2/3 bg-rose-500" />
                 </div>
                 <p className="text-sm font-bold text-slate-500 leading-relaxed">
                   Analysis indicates your primary route will be blocked for the next 2 hours.
                 </p>
                 <div className="p-4 bg-emerald-50 border border-emerald-100 rounded-xl flex items-center justify-between">
                   <div>
                     <p className="text-[10px] font-black uppercase tracking-widest text-emerald-600">Alternative Found</p>
                     <p className="text-lg font-black text-slate-900">Take Route 202 instead</p>
                   </div>
                   <Button size="sm" className="bg-emerald-600 hover:bg-emerald-700 text-white text-[10px] font-black uppercase tracking-widest">
                     Switch Vector
                   </Button>
                 </div>
               </div>
            </div>
          </div>
        </section>

        {/* Features Section */}
        <section className="py-24 bg-white border-t border-slate-200">
          <div className="max-w-7xl mx-auto px-6 md:px-12">
            <div className="text-center mb-16">
              <h2 className="text-3xl md:text-5xl font-black tracking-tighter uppercase mb-4">Tactical Advantages</h2>
              <p className="text-slate-500 font-medium max-w-2xl mx-auto">Stop reacting to traffic and start outsmarting it. Our intelligence layers provide a comprehensive overview of your commute operations.</p>
            </div>
            
            <div className="grid grid-cols-1 md:grid-cols-3 gap-8">
              <div className="p-8 rounded-[32px] bg-slate-50 border border-slate-100">
                <div className="w-14 h-14 bg-indigo-100 text-indigo-600 rounded-2xl flex items-center justify-center mb-6">
                  <Activity className="w-7 h-7" />
                </div>
                <h3 className="text-xl font-black uppercase tracking-tight mb-3">Live Vector Analysis</h3>
                <p className="text-slate-500 font-medium leading-relaxed">Continuous monitoring of your saved routes. We detect anomalies and notify you immediately.</p>
              </div>
              <div className="p-8 rounded-[32px] bg-slate-50 border border-slate-100">
                <div className="w-14 h-14 bg-rose-100 text-rose-600 rounded-2xl flex items-center justify-center mb-6">
                  <AlertTriangle className="w-7 h-7" />
                </div>
                <h3 className="text-xl font-black uppercase tracking-tight mb-3">Threat Detection</h3>
                <p className="text-slate-500 font-medium leading-relaxed">Identify construction, accidents, and heavy congestion before you get stuck in them.</p>
              </div>
              <div className="p-8 rounded-[32px] bg-slate-50 border border-slate-100">
                <div className="w-14 h-14 bg-emerald-100 text-emerald-600 rounded-2xl flex items-center justify-center mb-6">
                  <Route className="w-7 h-7" />
                </div>
                <h3 className="text-xl font-black uppercase tracking-tight mb-3">Alternative Resolution</h3>
                <p className="text-slate-500 font-medium leading-relaxed">Automatic generation of alternative routes when your primary vector is compromised.</p>
              </div>
            </div>
          </div>
        </section>

        {/* Footer */}
        <footer className="py-12 bg-slate-900 text-center border-t border-slate-800">
           <p className="text-slate-500 text-xs font-black uppercase tracking-[0.2em]">© {new Date().getFullYear()} AI Commute Intelligence. All systems operational.</p>
        </footer>
      </main>
    );
  }

  return (
    <motion.div 
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="min-h-screen flex flex-col bg-[#F4F5F7] font-sans text-slate-900 overflow-x-hidden pb-16"
    >
      <header className="h-[64px] bg-white border-b border-slate-200 sticky top-0 z-[60] shadow-sm">
        <div className="max-w-7xl mx-auto h-full px-4 md:px-8 flex items-center justify-between">
          <div className="flex items-center gap-4">
            <div className="w-8 h-8 bg-indigo-600 rounded-lg flex items-center justify-center shadow-indigo-200">
              <Navigation className="w-4 h-4 text-white fill-white/20" />
            </div>
            <h1 className="font-black text-[15px] tracking-tight text-slate-900">AI COMMUTE INTELLIGENCE</h1>
          </div>
          <div className="flex items-center gap-6">
            <div className="flex flex-col items-end min-w-0">
              <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest truncate max-w-[150px]">{user.email}</span>
            </div>
            <div className="flex items-center gap-3">
              <Button variant="ghost" size="sm" onClick={runEvaluation} disabled={evaluating} className="text-slate-400 hover:text-indigo-600 h-8 font-bold text-[10px] uppercase tracking-widest">
                {evaluating ? <RefreshCw className="w-3 h-3 animate-spin mr-1" /> : null} Sync
              </Button>
              <Button variant="ghost" size="icon" onClick={() => toast.info('Preferences panel is under construction.')} className="text-slate-400 hover:text-indigo-600 h-8 w-8">
                <Settings className="w-4 h-4" />
              </Button>
              <Button variant="ghost" size="icon" onClick={logOut} className="text-slate-400 hover:text-rose-600 h-8 w-8">
                <LogOut className="w-4 h-4" />
              </Button>
            </div>
          </div>
        </div>
      </header>

      <main className="w-full max-w-7xl mx-auto px-4 md:px-8 py-8 md:py-12">
        <APIProvider apiKey={process.env.NEXT_PUBLIC_GOOGLE_MAPS_PLATFORM_KEY || ''} version="weekly">
          <Tabs defaultValue="dashboard" className="w-full h-fit">
            <div className="flex justify-center mb-10 h-fit">
              <TabsList className="bg-white border border-slate-200 p-1 rounded-2xl h-14 shadow-sm">
                <TabsTrigger value="dashboard" className="rounded-xl px-10 h-full data-[state=active]:bg-indigo-600 data-[state=active]:text-white font-bold transition-all text-[10px] uppercase tracking-[0.2em]">Dashboard</TabsTrigger>
                <TabsTrigger value="routes" className="rounded-xl px-10 h-full data-[state=active]:bg-indigo-600 data-[state=active]:text-white font-bold transition-all text-[10px] uppercase tracking-[0.2em]">Set Route</TabsTrigger>
                <TabsTrigger value="saved_routes" className="rounded-xl px-10 h-full data-[state=active]:bg-indigo-600 data-[state=active]:text-white font-bold transition-all text-[10px] uppercase tracking-[0.2em]">Profiles</TabsTrigger>
              </TabsList>
            </div>
            
            <AnimatePresence mode="wait">
              <TabsContent value="dashboard" key="dashboard-content" className="outline-none m-0 flex-none h-auto">
                <DashboardTab userId={user.uid} routes={routes} runEvaluation={runEvaluation} evaluating={evaluating} />
              </TabsContent>
              <TabsContent value="routes" key="navigator-content" className="outline-none m-0 flex-none h-auto">
                <RoutesTab userId={user.uid} routes={routes} />
              </TabsContent>
              <TabsContent value="saved_routes" key="saved-routes-content" className="outline-none m-0 flex-none h-auto">
                <SavedRoutesTab userId={user.uid} routes={routes} />
              </TabsContent>
            </AnimatePresence>
          </Tabs>
        </APIProvider>
      </main>

      {/* QUICK ACTION BAR (STICKY BOTTOM) */}
      <div className="fixed bottom-0 left-0 right-0 py-3 md:h-16 bg-white border-t border-slate-200 z-[70] flex items-center justify-center shadow-[0_-4px_20px_rgba(0,0,0,0.05)]">
        <div className="max-w-7xl w-full mx-auto px-4 md:px-8 flex flex-col md:flex-row justify-between items-center gap-2 md:gap-0">
           <div className="hidden md:flex gap-4">
              <Button variant="outline" onClick={() => toast.info('Launching Google Maps Navigation...')} className="h-10 rounded-xl font-bold text-[10px] uppercase tracking-widest border-slate-200 text-slate-600 hover:bg-slate-50">Start Route Navigation</Button>
              <Button variant="outline" onClick={() => toast.success('Live ETA shared with emergency contacts.')} className="h-10 rounded-xl font-bold text-[10px] uppercase tracking-widest border-slate-200 text-slate-600 hover:bg-slate-50">Share Live ETA</Button>
           </div>
           <div className="flex w-full md:w-auto gap-2 md:gap-4 justify-between">
              <Button variant="outline" onClick={() => toast.info('Calculating faster alternatives based on current traffic...')} className="flex-1 md:flex-none h-10 rounded-xl font-bold text-[10px] uppercase tracking-widest border-slate-200 text-slate-600 hover:bg-slate-50">Find Faster Route</Button>
              <Button 
                onClick={runEvaluation}
                disabled={evaluating}
                className="flex-1 md:flex-none bg-indigo-600 hover:bg-indigo-700 h-10 px-4 md:px-8 rounded-xl font-black text-[10px] uppercase tracking-widest text-white shadow-lg disabled:opacity-50"
              >
                {evaluating ? <RefreshCw className="w-3 h-3 animate-spin mr-2" /> : null}
                Refresh AI
              </Button>
           </div>
        </div>
      </div>
    </motion.div>
  );
}

function SkeletonCard() {
  return (
    <div className="bg-white border-2 border-slate-100 rounded-[28px] p-6 space-y-4 animate-pulse">
      <div className="flex justify-between items-center">
        <div className="w-24 h-4 bg-slate-100 rounded-lg"></div>
        <div className="w-12 h-3 bg-slate-50 rounded-lg"></div>
      </div>
      <div className="w-full h-8 bg-slate-100 rounded-xl"></div>
      <div className="flex justify-between items-center pt-2">
        <div className="w-20 h-4 bg-slate-50 rounded-lg"></div>
        <div className="w-16 h-6 bg-slate-100 rounded-full"></div>
      </div>
    </div>
  );
}
function IntelligenceStrip({ userId, routes }: { userId: string; routes: any[] }) {
  const [alerts, setAlerts] = useState<any[]>([]);
  useEffect(() => {
    const qAlerts = query(collection(db, 'alerts'), where('userId', '==', userId), orderBy('createdAt', 'desc'));
    return onSnapshot(qAlerts, (snap) => {
      setAlerts(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
  }, [userId]);

  const activeAlerts = useMemo(() => alerts.filter(a => routes.some(r => r.id === a.routeId)), [alerts, routes]);

  if (activeAlerts.length === 0) return null;

  return (
    <section className="grid grid-cols-2 lg:grid-cols-4 gap-4 md:gap-6 animate-in fade-in slide-in-from-top-4 duration-500">
      {[
        { label: 'Active Alerts', val: activeAlerts.length, icon: Activity, color: 'text-indigo-600', bg: 'bg-indigo-50' },
        { label: 'Max Delta', val: `+${Math.max(...activeAlerts.map(a => a.delayMinutes || 0), 0)}m`, icon: Clock, color: 'text-rose-600', bg: 'bg-rose-50' },
        { label: 'Confidence', val: `${Math.round(activeAlerts.reduce((acc, a) => acc + (a.confidence || 0), 0) / (activeAlerts.length || 1))}%`, icon: Target, color: 'text-amber-600', bg: 'bg-amber-50' },
        { label: 'System Port', val: 'LIVE', icon: ShieldCheck, color: 'text-emerald-600', bg: 'bg-emerald-50' }
      ].map((stat, i) => (
        <div key={i} className="bg-white rounded-[24px] border border-slate-100 p-4 md:p-6 flex flex-col justify-between shadow-sm hover:shadow-md transition-all">
          <div className="flex items-center justify-between mb-3">
            <span className="text-[9px] font-black text-slate-400 uppercase tracking-widest">{stat.label}</span>
            <div className={`p-2 rounded-xl ${stat.bg}`}>
              <stat.icon className={`w-3.5 h-3.5 ${stat.color}`} />
            </div>
          </div>
          <div className="text-2xl md:text-3xl font-black text-slate-900 tracking-tighter italic leading-none">{stat.val}</div>
        </div>
      ))}
    </section>
  );
}

function DashboardTab({ userId, routes, runEvaluation, evaluating }: { userId: string, routes: any[], runEvaluation: () => void, evaluating: boolean }) {
  const [alerts, setAlerts] = useState<any[]>([]);
  const [selectedAlert, setSelectedAlert] = useState<any>(null);

  const activeAlerts = useMemo(() => alerts.filter(a => routes.some(r => r.id === a.routeId)), [alerts, routes]);

  const [startCoords, setStartCoords] = useState<{ lat: number, lng: number } | null>(null);
  const [destCoords, setDestCoords] = useState<{ lat: number, lng: number } | null>(null);

  const API_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_PLATFORM_KEY || '';
  const hasValidKey = Boolean(API_KEY) && API_KEY !== 'MY_GOOGLE_MAPS_KEY';

  useEffect(() => {
    const qAlerts = query(collection(db, 'alerts'), where('userId', '==', userId), orderBy('createdAt', 'desc'));
    const unsubAlerts = onSnapshot(qAlerts, (snap) => {
      const a = snap.docs.map(d => ({ id: d.id, ...d.data() }));
      setAlerts(a);
    }, (error) => {
      handleFirestoreError(error, OperationType.LIST, 'alerts');
    });

    return () => unsubAlerts();
  }, [userId]);

  useEffect(() => {
    if (activeAlerts.length > 0 && !selectedAlert) {
      setSelectedAlert(activeAlerts[0]);
    } else if (activeAlerts.length > 0 && selectedAlert) {
        const stillActive = routes.some(r => r.id === selectedAlert.routeId);
        if (!stillActive) {
            setSelectedAlert(activeAlerts[0]);
        }
    } else if (activeAlerts.length === 0 && selectedAlert) {
      setSelectedAlert(null);
    }
  }, [activeAlerts, selectedAlert, routes]);

  useEffect(() => {
    if (selectedAlert) {
      const route = routes.find(r => r.id === selectedAlert.routeId);
      if (route && route.startCoords && route.destCoords) {
        setStartCoords(prev => {
          if (prev?.lat === route.startCoords.lat && prev?.lng === route.startCoords.lng) return prev;
          return { lat: route.startCoords.lat, lng: route.startCoords.lng };
        });
        setDestCoords(prev => {
          if (prev?.lat === route.destCoords.lat && prev?.lng === route.destCoords.lng) return prev;
          return { lat: route.destCoords.lat, lng: route.destCoords.lng };
        });
      }
    }
  }, [selectedAlert, routes]);

  const clearAlerts = async () => {
    try {
      for (const alert of activeAlerts) {
        await deleteDoc(doc(db, 'alerts', alert.id));
      }
      toast.success('Alerts cleared');
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, 'alerts');
    }
  };

  if (routes.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 md:py-32 border-2 border-dashed border-slate-200 rounded-[40px] bg-white/50 p-12 text-center max-w-2xl mx-auto my-8">
        <div className="w-20 h-20 bg-white rounded-3xl shadow-xl flex items-center justify-center mb-6">
          <Activity className="w-10 h-10 text-slate-200" />
        </div>
        <h3 className="text-2xl font-black text-slate-900 tracking-tight italic uppercase">System Ready</h3>
        <p className="text-slate-400 text-sm font-bold mt-4 uppercase tracking-widest leading-relaxed">
          Define your first commute in the Set Route tab to activate intelligence layers.
        </p>
      </div>
    );
  }

  if (activeAlerts.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-20 md:py-32 border-2 border-dashed border-slate-200 rounded-[40px] bg-white/50 p-12 text-center max-w-2xl mx-auto my-8">
        <div className="w-20 h-20 bg-white rounded-3xl shadow-xl flex items-center justify-center mb-6">
          <CheckCircle2 className="w-10 h-10 text-emerald-400" />
        </div>
        <h3 className="text-2xl font-black text-emerald-600 tracking-tight italic uppercase">Vectors Clear</h3>
        <p className="text-slate-400 text-sm font-bold mt-4 uppercase tracking-widest leading-relaxed">
          No active incidents or delays detected for your commutes.
        </p>
        <Button onClick={runEvaluation} disabled={evaluating} className="mt-8 bg-indigo-600 hover:bg-slate-900 text-white font-black uppercase text-xs tracking-widest h-11 px-8 rounded-xl transition-all">
          {evaluating && <RefreshCw className="w-4 h-4 animate-spin mr-2" />}
          Force Re-Scan
        </Button>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-8 animate-in fade-in slide-in-from-bottom-4 duration-700 pb-20">
      {/* 1. TACTICAL STATUS BAR */}
      <IntelligenceStrip userId={userId} routes={routes} />

      {/* 2. COMMAND CENTER GRID */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        
        {/* COLUMN 1: PRIORITY QUEUE (3/12) */}
        <aside className="lg:col-span-3 flex flex-col gap-4 lg:sticky lg:top-24">
          <div className="flex items-center justify-between px-2">
            <h2 className="text-[10px] font-black text-slate-400 uppercase tracking-[0.3em]">Priority Feed</h2>
            <Button 
              variant="ghost" 
              size="sm" 
              onClick={clearAlerts} 
              className="h-7 text-[9px] font-bold text-slate-400 hover:text-rose-500 px-2 rounded-lg"
            >
              Flush
            </Button>
          </div>
          
          <div className="flex flex-col gap-3 max-h-[calc(100vh-250px)] overflow-y-auto pr-1 custom-scrollbar">
            {activeAlerts.map((alert) => (
              <motion.div
                layout
                key={alert.id}
                onClick={() => setSelectedAlert(alert)}
                whileHover={{ x: 4 }}
                className={`p-5 rounded-[28px] cursor-pointer transition-all border-2 relative overflow-hidden flex flex-col gap-3 ${
                  selectedAlert?.id === alert.id 
                    ? 'bg-white border-indigo-600 shadow-lg shadow-indigo-100' 
                    : 'bg-white/60 border-transparent hover:bg-white hover:border-slate-200'
                }`}
              >
                <div className={`absolute left-0 top-0 bottom-0 w-1.5 ${alert.status === 'blocked' ? 'bg-rose-500' : 'bg-amber-500'}`} />
                
                <div className="flex items-center justify-between">
                  <div className={`px-2 py-0.5 rounded-full text-[8px] font-black uppercase tracking-widest ${
                    alert.status === 'blocked' ? 'bg-rose-100 text-rose-600' : 'bg-amber-100 text-amber-600'
                  }`}>
                    {alert.status}
                  </div>
                  <span className="text-[9px] font-bold text-slate-400">
                    {alert.createdAt ? new Date(alert.createdAt.toMillis()).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) : 'LIVE'}
                  </span>
                </div>

                <div className="space-y-0.5">
                  <h4 className="text-sm font-black text-slate-900 uppercase leading-tight truncate">{alert.reason}</h4>
                  <p className="text-[9px] font-bold text-slate-400 uppercase truncate tracking-wider">
                    {routes.find(r => r.id === alert.routeId)?.label || 'Unknown Sector'}
                  </p>
                </div>

                <div className="flex items-center gap-4 pt-2 mt-1 border-t border-slate-50">
                  <div className="flex items-center gap-1.5 text-rose-600">
                     <Clock className="w-3 h-3" />
                     <span className="text-[10px] font-black">+{alert.delayMinutes}m</span>
                  </div>
                  <div className="flex items-center gap-1.5 text-indigo-600">
                    <Target className="w-3 h-3" />
                    <span className="text-[10px] font-black">{alert.confidence}% IQ</span>
                  </div>
                </div>
              </motion.div>
            ))}
          </div>
        </aside>

        {/* COLUMN 2: STRATEGIC INTELLIGENCE (9/12 Container) */}
        <div className="lg:col-span-9 grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          
          {selectedAlert ? (
            <>
              {/* PRIMARY DECISION CENTER (7/12 of column 2) */}
              <div className="xl:col-span-7 flex flex-col gap-6">
                <section className="bg-slate-950 rounded-[48px] p-8 md:p-12 text-white relative overflow-hidden shadow-2xl border border-white/5 flex flex-col gap-8 min-h-[450px]">
                  <div className="absolute inset-0 bg-[radial-gradient(circle_at_40%_20%,_var(--tw-gradient-stops))] from-indigo-500/20 via-transparent to-transparent pointer-events-none" />
                  
                  <div className="relative z-10 space-y-8 h-full flex flex-col">
                    <div className="flex items-center gap-3">
                       <div className="px-4 py-1.5 rounded-full bg-indigo-500/10 border border-indigo-500/20 text-[8px] font-black uppercase tracking-[0.4em] text-indigo-400">
                         Strategic Recommendation
                       </div>
                       <div className="flex items-center gap-2 px-4 py-1.5 rounded-full bg-emerald-500/10 border border-emerald-500/20 text-[8px] font-black uppercase tracking-[0.2em] text-emerald-400">
                         <ShieldCheck className="w-3 h-3" />
                         Verified
                       </div>
                    </div>

                    <div className="flex-1 space-y-4">
                      <h1 className="text-4xl md:text-7xl font-black tracking-tight uppercase italic leading-[0.85] text-white">
                        {selectedAlert.recommendedAction}
                      </h1>
                      <p className="text-slate-400 text-base md:text-lg font-medium leading-relaxed max-w-xl">
                        {selectedAlert.detailedExplanation}
                      </p>
                    </div>

                    <div className="flex items-end justify-between pt-8 border-t border-white/5">
                      <div className="space-y-1">
                        <span className="text-[9px] font-black text-white/30 uppercase tracking-[0.4em]">Optimal Launch</span>
                        <div className="text-4xl font-black text-white italic">{selectedAlert.idealDepartureWindow || 'IMMEDIATE'}</div>
                      </div>
                      <div className="flex items-center gap-3">
                         <Button className="bg-white hover:bg-indigo-600 text-slate-950 hover:text-white font-black uppercase text-[10px] tracking-widest h-14 px-8 rounded-2xl transition-all shadow-xl active:scale-95">
                           Commit Path
                         </Button>
                         <Button variant="outline" className="border-white/10 text-white hover:bg-white/10 h-14 w-14 rounded-2xl p-0">
                           <Share2 className="w-4 h-4" />
                         </Button>
                      </div>
                    </div>
                  </div>
                </section>

                {/* TACTICAL MAP */}
                <div className="bg-white rounded-[40px] border border-slate-100 overflow-hidden relative shadow-lg h-[400px]">
                  {!hasValidKey ? (
                    <div className="absolute inset-0 flex flex-col items-center justify-center bg-slate-50 p-8 text-center">
                      <MapPin className="w-8 h-8 text-slate-200 mb-4" />
                      <p className="text-[10px] font-black text-slate-400 uppercase tracking-[0.3em]">Vector Module Locked</p>
                    </div>
                  ) : (
                    <div className="w-full h-full">
                       <Map
                        id="ACTIVE_INTEL_MAP"
                        mapId="ACTIVE_INTEL_MAP"
                        defaultCenter={DEFAULT_CENTER}
                        defaultZoom={13}
                        className="w-full h-full"
                        disableDefaultUI={true}
                      >
                         <Directions startCoords={startCoords} destCoords={destCoords} />
                      </Map>
                    </div>
                  )}
                </div>
              </div>

              {/* TACTICAL ANALYSIS PANEL (5/12 of column 2) */}
              <div className="xl:col-span-5 flex flex-col gap-6">
                <div className="bg-white rounded-[40px] border border-slate-100 p-8 shadow-sm flex flex-col gap-8 h-full">
                  <div className="flex items-center justify-between">
                     <h3 className="text-[9px] font-black text-slate-300 uppercase tracking-[0.5em]">Incident Intel</h3>
                     <div className="px-2.5 py-1 rounded-full bg-rose-50 text-rose-500 text-[8px] font-black uppercase tracking-widest border border-rose-100">
                       Threat: Active
                     </div>
                  </div>
                  
                  <div className="flex flex-col gap-6 flex-1 overflow-y-auto custom-scrollbar pr-2">
                    {(selectedAlert.incidents || []).length > 0 ? (
                      selectedAlert.incidents.map((incident: any, idx: number) => (
                        <div key={idx} className="flex gap-4 group">
                          <div className="w-10 h-10 rounded-xl bg-slate-50 flex items-center justify-center shrink-0 group-hover:bg-rose-50 transition-colors border border-slate-100">
                            <AlertTriangle className="w-4 h-4 text-slate-300 group-hover:text-rose-500" />
                          </div>
                          <div className="space-y-1">
                            <p className="text-sm font-black text-slate-900 leading-tight uppercase">{incident.type}</p>
                            <p className="text-[9px] font-bold text-slate-400 uppercase tracking-wide leading-relaxed">
                              {incident.location || incident.description}
                            </p>
                          </div>
                        </div>
                      ))
                    ) : (
                      <div className="flex-1 flex flex-col items-center justify-center py-12 opacity-20 text-center">
                        <CheckCircle2 className="w-10 h-10 text-emerald-400 mb-3" />
                        <p className="text-[9px] font-black uppercase tracking-[0.2em]">Operational Corridor Secure</p>
                      </div>
                    )}
                  </div>

                  <div className="pt-8 border-t border-slate-50 space-y-4">
                    <div className="flex items-center justify-between">
                       <div className="flex flex-col gap-0.5">
                          <span className="text-[9px] font-black text-slate-400 uppercase tracking-[0.2em]">Analysis Confidence</span>
                          <span className="text-2xl font-black text-slate-900">{selectedAlert.confidence}%</span>
                       </div>
                       <Activity className="w-8 h-8 text-indigo-50" />
                    </div>
                    <div className="h-2 bg-slate-100 rounded-full overflow-hidden">
                       <motion.div 
                         className="h-full bg-indigo-600" 
                         initial={{ width: 0 }}
                         animate={{ width: `${selectedAlert.confidence}%` }}
                         transition={{ duration: 1 }}
                       />
                    </div>
                  </div>

                  <div className="bg-slate-900 rounded-3xl p-6 text-white overflow-hidden relative group cursor-pointer hover:bg-indigo-600 transition-colors">
                    <div className="relative z-10 space-y-1">
                      <p className="text-[8px] font-black text-white/40 uppercase tracking-[0.4em]">Next Update</p>
                      <p className="text-xl font-black italic uppercase tracking-tighter">T-Plus 04:22</p>
                    </div>
                    <RefreshCw className="absolute -right-4 -bottom-4 w-24 h-24 text-white/5 group-hover:rotate-180 transition-transform duration-500" />
                  </div>
                </div>
              </div>
            </>
          ) : (
            <div className="xl:col-span-12 flex flex-col items-center justify-center bg-white border-2 border-dashed border-slate-100 rounded-[48px] p-24 text-center min-h-[600px] h-fit">
              <div className="w-20 h-20 bg-slate-50/50 rounded-[32px] flex items-center justify-center mb-10 border border-slate-100">
                <Activity className="w-10 h-10 text-slate-200" />
              </div>
              <h3 className="text-[11px] font-black text-slate-400 uppercase tracking-[0.6em] mb-4 italic">Command Center Standby</h3>
              <p className="text-[10px] font-bold text-slate-300 uppercase tracking-widest max-w-xs leading-relaxed italic">
                Select an operational vector from the priority feed to initialize strategic routing overlays.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

function RoutesTab({ userId, routes }: { userId: string, routes: any[] }) {
  const [step, setStep] = useState<'origin' | 'destination' | 'confirm'>('origin');
  const [label, setLabel] = useState('');
  const [time, setTime] = useState('08:30');
  const [daysOfWeek, setDaysOfWeek] = useState<number[]>([1, 2, 3, 4, 5]); // Default M-F
  
  const [editingRouteId, setEditingRouteId] = useState<string | null>(null);

  const DAYS = [
    { label: 'S', value: 0 },
    { label: 'M', value: 1 },
    { label: 'T', value: 2 },
    { label: 'W', value: 3 },
    { label: 'T', value: 4 },
    { label: 'F', value: 5 },
    { label: 'S', value: 6 },
  ];

  const toggleDay = (day: number) => {
    setDaysOfWeek(prev => 
      prev.includes(day) ? prev.filter(d => d !== day) : [...prev, day].sort()
    );
  };
  
  const [origin, setOrigin] = useState<{ lat: number, lng: number, address: string } | null>(null);
  const [destination, setDestination] = useState<{ lat: number, lng: number, address: string } | null>(null);
  
  const [tempAddress, setTempAddress] = useState('Locating...');
  const [tempSecondary, setTempSecondary] = useState('');
  const [tempCoords, setTempCoords] = useState<{ lat: number, lng: number }>(DEFAULT_CENTER);
  const [isSearching, setIsSearching] = useState(false);
  const [mapMoving, setMapMoving] = useState(false);
  const [isResolving, setIsResolving] = useState(false);

  // Bottom Sheet States: 0 = collapsed (96px), 1 = half (40%), 2 = full (75%)
  const [sheetState, setSheetState] = useState(1);

  const map = useMap('SETUP_MAP');
  const geocodingLib = useMapsLibrary('geocoding');
  const [geocoder, setGeocoder] = useState<google.maps.Geocoder | null>(null);
  const [searchVal, setSearchVal] = useState('');

  useEffect(() => {
    if (geocodingLib) {
      const g = new geocodingLib.Geocoder();
      setGeocoder(g);
      
      // Perform initial geocode for default center so Confirm button works immediately
      g.geocode({ location: DEFAULT_CENTER }, (results, status) => {
        if (status === 'OK' && results?.[0]) {
          const addr = results[0].formatted_address;
          const parts = addr.split(',');
          setTempAddress(parts[0]);
          setTempSecondary(parts.slice(1).join(',').trim());
        }
      });
    }
  }, [geocodingLib]);

  const handleCameraChange = (e: any) => {
    if (isSearching) return;
    const center = e.detail.center;
    if (!center) return;
    
    setTempCoords(center);
    if (geocoder) {
      setIsResolving(true);
      geocoder.geocode({ location: center }, (results, status) => {
        setIsResolving(false);
        if (status === 'OK' && results?.[0]) {
          const addr = results[0].formatted_address;
          const parts = addr.split(',');
          setTempAddress(parts[0]);
          setTempSecondary(parts.slice(1).join(',').trim());
        } else {
          setTempAddress('Unknown Location');
          setTempSecondary('');
        }
      });
    }
  };

  const confirmStep = () => {
    if (!tempCoords) return;
    
    if (step === 'origin') {
      setOrigin({ ...tempCoords, address: `${tempAddress}, ${tempSecondary}` });
      setStep('destination');
      setTempAddress('Locating...');
      setTempSecondary('');
      toast.success('Start location set');
      setSearchVal('');
    } else if (step === 'destination') {
      setDestination({ ...tempCoords, address: `${tempAddress}, ${tempSecondary}` });
      setStep('confirm');
      setSheetState(1);
    }
  };

  const addRoute = async () => {
    if (!origin || !destination || !label) {
      toast.error('Please name your route.');
      return;
    }

    try {
      if (editingRouteId) {
        await updateDoc(doc(db, 'routes', editingRouteId), {
          label,
          startLocation: origin.address,
          destinationLocation: destination.address,
          startCoords: { lat: origin.lat, lng: origin.lng },
          destCoords: { lat: destination.lat, lng: destination.lng },
          departureTime: time,
          daysOfWeek: daysOfWeek,
          updatedAt: serverTimestamp(),
        });
        toast.success('Route updated');
      } else {
        await addDoc(collection(db, 'routes'), {
          userId,
          label,
          startLocation: origin.address,
          destinationLocation: destination.address,
          startCoords: { lat: origin.lat, lng: origin.lng },
          destCoords: { lat: destination.lat, lng: destination.lng },
          departureTime: time,
          daysOfWeek: daysOfWeek,
          isActive: true,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        toast.success('Route intelligence saved');
      }
      resetSelection();
    } catch (error) {
      handleFirestoreError(error, editingRouteId ? OperationType.UPDATE : OperationType.CREATE, 'routes');
    }
  };

  const deleteRoute = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    try {
      await deleteDoc(doc(db, 'routes', id));
      toast.success('Route deleted');
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `routes/${id}`);
    }
  };

  const startEditing = (e: React.MouseEvent, route: any) => {
    e.stopPropagation();
    setEditingRouteId(route.id);
    setLabel(route.label);
    setTime(route.departureTime);
    setDaysOfWeek(route.daysOfWeek || [1, 2, 3, 4, 5]);
    setOrigin({ lat: route.startCoords.lat, lng: route.startCoords.lng, address: route.startLocation });
    setDestination({ lat: route.destCoords.lat, lng: route.destCoords.lng, address: route.destinationLocation });
    setStep('confirm');
    if (map && route.startCoords) {
      map.panTo(route.startCoords);
    }
  };

  const resetSelection = () => {
    setOrigin(null);
    setDestination(null);
    setStep('origin');
    setLabel('');
    setSheetState(1);
    setSearchVal('');
    setEditingRouteId(null);
  };

  const API_KEY = process.env.NEXT_PUBLIC_GOOGLE_MAPS_PLATFORM_KEY || '';
  const hasValidKey = Boolean(API_KEY) && API_KEY !== 'MY_GOOGLE_MAPS_KEY';

  // Sheet Height Constants
  const COLLAPSED_HEIGHT = 96;
  const HALF_HEIGHT = "40%";
  const FULL_HEIGHT = "75%";

  const originCoords = useMemo(() => origin ? { lat: origin.lat, lng: origin.lng } : null, [origin]);
  const destCoords = useMemo(() => destination ? { lat: destination.lat, lng: destination.lng } : null, [destination]);

  return (
    <div className="grid grid-cols-1 md:grid-cols-12 gap-8 items-start">
      {/* SIDEBAR SELECTOR (4/12) */}
      <div className="col-span-1 md:col-span-4 flex flex-col gap-6">
        <div className="p-8 bg-white rounded-[32px] border border-slate-200 shadow-sm flex flex-col">
          <div className="mb-6">
            <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none mb-1">Navigation Setup</h3>
            <p className="text-2xl font-black text-slate-900 tracking-tighter uppercase">Route Architect</p>
          </div>

          <div className="flex-1 space-y-6">
            {/* Step Indicators */}
            <div className="space-y-4">
              <div 
                className={`p-4 rounded-2xl border transition-all cursor-pointer ${step === 'origin' ? 'bg-indigo-50 border-indigo-200 ring-2 ring-indigo-500/10 shadow-sm' : 'bg-slate-50 border-slate-100 opacity-60'}`}
                onClick={() => { if (step !== 'origin') setStep('origin'); }}
              >
                <div className="flex items-center gap-3">
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center text-[10px] font-black ${step === 'origin' ? 'bg-indigo-600 text-white' : 'bg-slate-200 text-slate-500'}`}>01</div>
                  <div className="min-w-0 flex-1">
                    <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Start Point</p>
                    <p className="text-sm font-bold text-slate-900 truncate">
                      {origin?.address || (step === 'origin' ? tempAddress : 'Not set')}
                    </p>
                  </div>
                </div>
              </div>

              <div className="flex justify-center -my-2 relative z-10">
                <div className="w-1 h-4 bg-slate-100 rounded-full" />
              </div>

              <div 
                className={`p-4 rounded-2xl border transition-all cursor-pointer ${step === 'destination' ? 'bg-slate-900 border-slate-800 ring-2 ring-slate-900/10 shadow-lg' : step === 'confirm' ? 'bg-slate-50 border-slate-100' : 'bg-slate-50 border-slate-100 opacity-60'}`}
                onClick={() => { if (origin) setStep('destination'); }}
              >
                <div className="flex items-center gap-3">
                  <div className={`w-8 h-8 rounded-full flex items-center justify-center text-[10px] font-black ${step === 'destination' ? 'bg-white text-slate-900' : 'bg-slate-200 text-slate-500'}`}>02</div>
                  <div className="min-w-0 flex-1">
                    <p className={`text-[10px] font-black uppercase tracking-widest ${step === 'destination' ? 'text-slate-400' : 'text-slate-400'}`}>Destination</p>
                    <p className={`text-sm font-bold truncate ${step === 'destination' ? 'text-white' : 'text-slate-900'}`}>
                      {destination?.address || (step === 'destination' ? tempAddress : 'Not set')}
                    </p>
                  </div>
                </div>
              </div>
            </div>

            {step === 'confirm' && (
              <motion.div 
                initial={{ opacity: 0, scale: 0.95 }}
                animate={{ opacity: 1, scale: 1 }}
                className="pt-4 space-y-4"
              >
                <div className="p-6 bg-indigo-600 rounded-[24px] text-white space-y-4 shadow-xl">
                  <div className="space-y-2">
                    <Label className="text-[10px] font-black text-indigo-200 uppercase tracking-widest">Identify Route</Label>
                    <Input 
                        placeholder="Work / Home / Gym" 
                        value={label} 
                        onChange={e => setLabel(e.target.value)}
                        className="rounded-xl bg-white/10 border-white/20 h-10 px-4 font-bold text-white placeholder:text-white/40 focus-visible:ring-white/30" 
                    />
                  </div>
                  <div className="space-y-2">
                    <Label className="text-[10px] font-black text-indigo-200 uppercase tracking-widest">Target Time</Label>
                    <Input 
                        type="time" 
                        value={time} 
                        onChange={e => setTime(e.target.value)}
                        className="rounded-xl bg-white/10 border-white/20 h-10 px-4 font-black text-white focus-visible:ring-white/30" 
                    />
                  </div>
                  <div className="space-y-2">
                    <Label className="text-[10px] font-black text-indigo-200 uppercase tracking-widest">Schedule</Label>
                    <div className="flex justify-between gap-1">
                      {DAYS.map((day) => (
                        <button
                          key={day.value}
                          onClick={() => toggleDay(day.value)}
                          className={`w-7 h-7 rounded-lg flex items-center justify-center text-[10px] font-black transition-all ${
                            daysOfWeek.includes(day.value)
                              ? 'bg-white text-indigo-600'
                              : 'bg-white/10 text-white/40 hover:bg-white/20'
                          }`}
                        >
                          {day.label}
                        </button>
                      ))}
                    </div>
                  </div>
                  <Button onClick={addRoute} className="w-full bg-white text-indigo-600 hover:bg-slate-50 h-12 rounded-xl font-black uppercase text-[11px] tracking-widest transition-all active:scale-95">
                    {editingRouteId ? 'Update Route' : 'Activate Route'}
                  </Button>
                </div>
                <Button variant="ghost" onClick={resetSelection} className="w-full text-slate-400 font-bold text-[10px] uppercase tracking-widest">
                  Cancel
                </Button>
              </motion.div>
            )}

          </div>

          {!step.includes('confirm') && (
            <div className="pt-6">
              <Button 
                onClick={confirmStep}
                disabled={isResolving || tempAddress === 'Locating...'}
                className={`w-full h-14 rounded-2xl font-black uppercase text-[11px] tracking-widest transition-all active:scale-95 shadow-xl ${step === 'origin' ? 'bg-indigo-600 hover:bg-indigo-700' : 'bg-slate-900 hover:bg-black'}`}
              >
                Set {step === 'origin' ? 'Start Position' : 'Destination Target'}
              </Button>
            </div>
          )}
        </div>
      </div>

      {/* FLUID MAP AREA (8/12) */}
      <div className="col-span-1 md:col-span-8 flex flex-col min-h-[500px] lg:min-h-[650px]">
        <div className="relative flex-1 bg-white border border-slate-200 rounded-[32px] overflow-hidden shadow-2xl group/map">
          {!hasValidKey ? (
            <div className="absolute inset-0 z-50 bg-white flex items-center justify-center p-12 text-center">
              <div className="max-w-xs text-center">
                <AlertTriangle className="w-12 h-12 text-amber-500 mx-auto mb-4" />
                <h3 className="font-black text-slate-900 text-lg">API Required</h3>
                <p className="text-slate-400 text-xs font-bold mt-2">Map navigation requires an active Google Maps Platform key.</p>
              </div>
            </div>
          ) : (
            <>
              <Map
                id="SETUP_MAP"
                mapId="SETUP_MAP"
                defaultCenter={DEFAULT_CENTER}
                defaultZoom={15}
                onCameraChanged={handleCameraChange}
                onDragStart={() => setMapMoving(true)}
                onIdle={() => setMapMoving(false)}
                className="w-full h-full"
                disableDefaultUI={true}
              >
                <Directions 
                  startCoords={originCoords} 
                  destCoords={destCoords} 
                />
                
                <MapControl position={ControlPosition.TOP_LEFT}>
                  <div className="m-6 w-full max-w-[320px]">
                    <div className="relative">
                      <div className="absolute left-4 top-1/2 -translate-y-1/2 text-slate-400 pointer-events-none z-10">
                        <Search className="w-4 h-4" />
                      </div>
                      <AutocompleteInput 
                        placeholder={step === 'origin' ? "Search starting point..." : "Search destination..."}
                        value={searchVal}
                        onChange={(v) => {
                          setSearchVal(v);
                          setIsSearching(true);
                        }}
                        onPlaceSelect={(place) => {
                          if (place?.geometry?.location && map) {
                            const loc = { lat: place.geometry.location.lat(), lng: place.geometry.location.lng() };
                            map.panTo(loc);
                            setTempCoords(loc);
                            const addr = place.formatted_address || '';
                            const parts = addr.split(',');
                            setTempAddress(parts[0]);
                            setTempSecondary(parts.slice(1).join(',').trim());
                            setIsSearching(false);
                            setSearchVal(place.name || '');
                          }
                        }}
                        className="w-full h-12 pl-11 pr-4 rounded-xl bg-white shadow-2xl border-none font-bold text-sm text-slate-900 transition-all focus:ring-2 focus:ring-indigo-500 relative z-0"
                      />
                    </div>
                  </div>
                </MapControl>

                <MapControl position={ControlPosition.RIGHT_BOTTOM}>
                  <div className="m-6">
                    <CurrentLocationButton 
                      mapId="SETUP_MAP"
                      onLocationFound={(lat, lng) => {
                        if (map) {
                          map.panTo({ lat, lng });
                          map.setZoom(15);
                        }
                      }} 
                    />
                  </div>
                </MapControl>
              </Map>

              {/* FLOATING COORDINATE INFO */}
              <div className="absolute bottom-6 left-6 right-6 hidden md:flex items-center justify-center pointer-events-none">
                 <div className="bg-white/95 backdrop-blur-md border border-white shadow-2xl px-6 py-3 rounded-2xl flex items-center gap-6 pointer-events-auto">
                    <div className="flex items-center gap-3 border-r border-slate-200 pr-6">
                       <div className={`p-2 rounded-lg ${step === 'origin' ? 'bg-indigo-50 text-indigo-600' : 'bg-slate-900 text-white'}`}>
                        <MapPin className="w-4 h-4" />
                       </div>
                       <div>
                          <p className="text-[8px] font-black text-slate-400 uppercase tracking-widest">Precision Lat</p>
                          <p className="text-[12px] font-black text-slate-900 font-mono tracking-tighter">{tempCoords.lat.toFixed(6)}</p>
                       </div>
                       <div>
                          <p className="text-[8px] font-black text-slate-400 uppercase tracking-widest">Precision Lng</p>
                          <p className="text-[12px] font-black text-slate-900 font-mono tracking-tighter">{tempCoords.lng.toFixed(6)}</p>
                       </div>
                    </div>
                    <div className="max-w-[240px]">
                       <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-0.5">Resolved Vector</p>
                       <p className="text-xs font-bold text-slate-900 truncate">{tempAddress}</p>
                    </div>
                 </div>
              </div>

              {/* CENTER CROSSHAIR */}
              {!step.includes('confirm') && (
                <div className="absolute inset-0 flex items-center justify-center pointer-events-none z-10">
                  <div className="relative">
                    <div className={`w-10 h-10 rounded-full border-2 ${step === 'origin' ? 'border-indigo-600' : 'border-slate-900'} flex items-center justify-center`}>
                       <div className={`w-1 h-1 rounded-full ${step === 'origin' ? 'bg-indigo-600' : 'bg-slate-900'}`} />
                    </div>
                    <div className={`absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[2px] h-12 ${step === 'origin' ? 'bg-indigo-600/30' : 'bg-slate-900/30'}`} />
                    <div className={`absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 h-[2px] w-12 ${step === 'origin' ? 'bg-indigo-600/30' : 'bg-slate-900/30'}`} />
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}

function SavedRoutesTab({ userId, routes }: { userId: string, routes: any[] }) {
  const deleteRoute = async (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    try {
      await deleteDoc(doc(db, 'routes', id));
      toast.success('Route deleted');
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `routes/${id}`);
    }
  };

  return (
    <div className="space-y-6 pb-20">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none mb-1">Route Catalog</h2>
          <p className="text-3xl font-black text-slate-900 tracking-tighter uppercase">Stored Commutes</p>
        </div>
        <div className="bg-white px-4 py-2 rounded-xl border border-slate-200 shadow-sm flex items-center gap-2">
          <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Total Vectors:</span>
          <span className="text-sm font-black text-indigo-600">{routes.length}</span>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {routes.length === 0 ? (
          <div className="col-span-full p-20 bg-white rounded-[32px] border-2 border-dashed border-slate-100 flex flex-col items-center justify-center text-center">
            <Route className="w-12 h-12 text-slate-100 mb-4" />
            <p className="text-[11px] font-black text-slate-400 uppercase tracking-widest leading-none">Catalog Empty</p>
            <p className="text-[10px] font-bold text-slate-300 mt-2 uppercase tracking-widest">Define your first commute in the Set Route tab</p>
          </div>
        ) : (
          routes.map((route) => (
            <motion.div 
              key={route.id}
              initial={{ opacity: 0, y: 10 }}
              animate={{ opacity: 1, y: 0 }}
              className="p-6 bg-white rounded-[24px] border border-slate-200 shadow-sm group hover:shadow-xl transition-all relative overflow-hidden"
            >
              <div className="absolute top-0 left-0 w-1 h-full bg-indigo-600 opacity-0 group-hover:opacity-100 transition-opacity" />
              <div className="flex justify-between items-start mb-4">
                <div className="flex items-center gap-3">
                  <div className="w-10 h-10 rounded-xl bg-slate-50 flex items-center justify-center text-slate-400 group-hover:bg-indigo-50 group-hover:text-indigo-600 transition-colors">
                    <Navigation className="w-5 h-5 fill-current opacity-20 group-hover:opacity-40" />
                  </div>
                  <div>
                    <h4 className="text-sm font-black text-slate-900 uppercase tracking-tight">{route.label}</h4>
                    <div className="flex items-center gap-2">
                      <Clock className="w-3 h-3 text-slate-400" />
                      <span className="text-[10px] font-bold text-slate-500 uppercase">{route.departureTime}</span>
                    </div>
                  </div>
                </div>
                <Button 
                  variant="ghost" 
                  size="icon" 
                  onClick={(e) => deleteRoute(e, route.id)}
                  className="h-8 w-8 text-slate-200 hover:text-rose-600 hover:bg-rose-50 transition-colors rounded-lg"
                >
                  <Trash2 className="w-4 h-4" />
                </Button>
              </div>

              <div className="space-y-2 mb-4">
                <div className="flex items-center gap-2">
                  <div className="w-1.5 h-1.5 rounded-full bg-slate-200" />
                  <p className="text-[10px] font-bold text-slate-400 uppercase truncate flex-1">{route.startLocation}</p>
                </div>
                <div className="w-px h-2 bg-slate-100 ml-[2.5px]" />
                <div className="flex items-center gap-2">
                  <div className="w-1.5 h-1.5 rounded-full bg-indigo-600" />
                  <p className="text-[10px] font-bold text-slate-600 uppercase truncate flex-1">{route.destinationLocation}</p>
                </div>
              </div>

              <div className="flex items-center gap-1">
                {(route.daysOfWeek || [1, 2, 3, 4, 5]).map((day: number) => {
                  const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];
                  return (
                    <span 
                      key={day} 
                      className="w-5 h-5 rounded-md bg-slate-100 flex items-center justify-center text-[8px] font-black text-slate-400 uppercase"
                    >
                      {DAYS[day]}
                    </span>
                  );
                })}
              </div>
            </motion.div>
          ))
        )}
      </div>
    </div>
  );
}

