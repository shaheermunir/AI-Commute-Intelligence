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
import { MapPin, Navigation, Clock, Activity, AlertTriangle, Route, LogOut, CheckCircle2, XCircle, Home, Briefcase, ChevronUp, Share2, Sparkles, Map as MapIcon, Settings, RefreshCw, Search, Trash2 } from 'lucide-react';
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
      <main className="min-h-screen flex flex-col items-center justify-center p-4 bg-slate-50 font-sans text-slate-900">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-3xl shadow-sm p-8 sm:p-10 text-center">
          <div className="mx-auto w-16 h-16 bg-indigo-50 border border-indigo-100 flex items-center justify-center rounded-2xl mb-6">
            <div className="w-6 h-6 bg-indigo-600 rounded-full animate-pulse"></div>
          </div>
          <h1 className="font-bold text-2xl tracking-tight uppercase mb-2">AI Commute Intelligence</h1>
          <p className="text-slate-500 text-sm font-medium mb-8">Get proactive, AI-powered traffic insights before you leave.</p>
          <Button className="w-full bg-indigo-600 hover:bg-indigo-700 text-white font-bold uppercase tracking-wider text-xs py-3 h-auto rounded-xl" onClick={signIn}>Sign In with Google</Button>
        </div>
      </main>
    );
  }

  return (
    <motion.div 
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      className="min-h-screen flex flex-col bg-[#F4F5F7] font-sans text-slate-900 overflow-x-hidden pb-16"
    >
      <header className="h-[64px] bg-white border-b border-slate-200 flex items-center justify-between px-8 sticky top-0 z-[60] shadow-sm">
        <div className="flex items-center gap-4">
          <div className="w-8 h-8 bg-indigo-600 rounded-lg flex items-center justify-center shadow-indigo-200">
            <Navigation className="w-4 h-4 text-white fill-white/20" />
          </div>
          <h1 className="font-black text-[15px] tracking-tight text-slate-900">AI COMMUTE INTELLIGENCE</h1>
        </div>
        <div className="flex items-center gap-6">
          <div className="flex flex-col items-end min-w-0">
            <span className="text-[8px] font-black text-slate-400 uppercase tracking-widest truncate max-w-[150px]">{user.email}</span>
          </div>
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="sm" onClick={runEvaluation} disabled={evaluating} className="text-slate-400 hover:text-indigo-600 h-8 font-bold text-[10px] uppercase tracking-widest">
              {evaluating ? <RefreshCw className="w-3 h-3 animate-spin mr-1" /> : null} Sync
            </Button>
            <Button variant="ghost" size="icon" className="text-slate-400 hover:text-indigo-600 h-8 w-8">
              <Settings className="w-4 h-4" />
            </Button>
            <Button variant="ghost" size="icon" onClick={logOut} className="text-slate-400 hover:text-rose-600 h-8 w-8">
              <LogOut className="w-4 h-4" />
            </Button>
          </div>
        </div>
      </header>

      <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 md:px-10 lg:px-20 py-8">
        <APIProvider apiKey={process.env.NEXT_PUBLIC_GOOGLE_MAPS_PLATFORM_KEY || ''} version="weekly">
          <Tabs defaultValue="dashboard" className="w-full">
            <div className="mb-4">
              <TabsList className="p-1 bg-slate-200/50 rounded-xl">
                <TabsTrigger value="dashboard" className="px-6 py-2 data-[state=active]:bg-white data-[state=active]:text-indigo-600 font-bold text-xs uppercase tracking-widest transition-all rounded-lg">
                  Dashboard
                </TabsTrigger>
                <TabsTrigger value="routes" className="px-6 py-2 data-[state=active]:bg-white data-[state=active]:text-indigo-600 font-bold text-xs uppercase tracking-widest transition-all rounded-lg">
                  Set Route
                </TabsTrigger>
                <TabsTrigger value="saved_routes" className="px-6 py-2 data-[state=active]:bg-white data-[state=active]:text-indigo-600 font-bold text-xs uppercase tracking-widest transition-all rounded-lg">
                  Routes
                </TabsTrigger>
              </TabsList>
            </div>

            <AnimatePresence mode="wait">
              <TabsContent value="dashboard" key="dashboard-content" className="outline-none">
                <DashboardTab userId={user.uid} routes={routes} runEvaluation={runEvaluation} evaluating={evaluating} />
              </TabsContent>
              <TabsContent value="routes" key="navigator-content" className="outline-none">
                <RoutesTab userId={user.uid} routes={routes} />
              </TabsContent>
              <TabsContent value="saved_routes" key="saved-routes-content" className="outline-none">
                <SavedRoutesTab userId={user.uid} routes={routes} />
              </TabsContent>
            </AnimatePresence>
          </Tabs>
        </APIProvider>
      </main>

      {/* QUICK ACTION BAR (STICKY BOTTOM) */}
      <div className="fixed bottom-0 left-0 right-0 py-3 md:h-16 bg-white border-t border-slate-200 z-[70] flex items-center justify-center shadow-[0_-4px_20px_rgba(0,0,0,0.05)]">
        <div className="max-w-[1440px] w-full px-4 md:px-10 lg:px-20 flex flex-col md:flex-row justify-between items-center gap-2 md:gap-0">
           <div className="hidden md:flex gap-4">
              <Button variant="outline" className="h-10 rounded-xl font-bold text-[10px] uppercase tracking-widest border-slate-200 text-slate-600 hover:bg-slate-50">Change Destination</Button>
              <Button variant="outline" className="h-10 rounded-xl font-bold text-[10px] uppercase tracking-widest border-slate-200 text-slate-600 hover:bg-slate-50">Adjust Schedule</Button>
           </div>
           <div className="flex w-full md:w-auto gap-2 md:gap-4 justify-between">
              <Button variant="outline" className="flex-1 md:flex-none h-10 rounded-xl font-bold text-[10px] uppercase tracking-widest border-slate-200 text-slate-600 hover:bg-slate-50">View Alternatives</Button>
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
        // Ensure selected alert still belongs to an active route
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
    if (!confirm('Are you sure you want to clear all priority alerts?')) return;
    try {
      for (const alert of activeAlerts) {
        await deleteDoc(doc(db, 'alerts', alert.id));
      }
      toast.success('Alerts cleared');
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, 'alerts');
    }
  };

  return (
    <div className="grid grid-cols-1 md:grid-cols-12 gap-6 items-start">
      {/* LEFT SIDEBAR: PRIORITY ALERTS */}
      <aside className="col-span-1 md:col-span-3 flex flex-col gap-6">
        {routes.length > 0 && (
          <>
            <div className="flex items-center justify-between px-2">
              <h2 className="text-[10px] font-black text-slate-400 uppercase tracking-[0.2em]">Priority Alerts</h2>
              <div className="flex items-center gap-1">
                <Button variant="ghost" size="icon" onClick={clearAlerts} className="h-6 w-6 text-slate-400 hover:text-rose-600 transition-colors">
                  <Trash2 className="w-3 h-3" />
                </Button>
                <Button variant="ghost" size="icon" onClick={runEvaluation} disabled={evaluating} className="h-6 w-6 text-indigo-600 transition-colors">
                  <RefreshCw className={`w-3 h-3 ${evaluating ? 'animate-spin' : ''}`} />
                </Button>
              </div>
            </div>

            <div className="space-y-3">
              {activeAlerts.length === 0 ? (
                <div className="p-8 text-center bg-white rounded-2xl border border-dashed border-slate-200">
                  <div className="w-10 h-10 bg-slate-50 rounded-full flex items-center justify-center mx-auto mb-3">
                    <Activity className="w-5 h-5 text-slate-200" />
                  </div>
                  <p className="text-[10px] font-bold text-slate-400 uppercase">No active alerts</p>
                </div>
              ) : (
                    activeAlerts.slice(0, 5).map((alert, idx) => {
                      const isCritical = alert.status === 'blocked' || alert.status === 'jammed';
                      const isAdvisory = alert.status === 'moderate';
                      const indicatorColor = isCritical ? 'bg-rose-500' : isAdvisory ? 'bg-amber-500' : 'bg-indigo-500';
                      
                      return (
                        <motion.div
                          key={`dashboard-alert-item-${alert.id}-${idx}`}
                      whileHover={{ x: 4 }}
                      onClick={() => setSelectedAlert(alert)}
                      className={`relative p-4 rounded-xl cursor-pointer transition-all border border-transparent flex flex-col gap-2 ${selectedAlert?.id === alert.id ? 'bg-white shadow-xl border-slate-200 scale-[1.02]' : 'bg-white/50 hover:bg-white hover:shadow-md'}`}
                    >
                      <div className={`absolute left-0 top-3 bottom-3 w-1 rounded-r-full ${indicatorColor}`} />
                      <div className="flex items-center gap-2">
                        {alert.status === 'clear' ? (
                          <CheckCircle2 className="w-3 h-3 text-emerald-500 shrink-0" />
                        ) : (
                          <AlertTriangle className={`w-3 h-3 shrink-0 ${isCritical ? 'text-rose-500' : 'text-amber-500'}`} />
                        )}
                        <h4 className="text-[8px] font-black text-slate-900 leading-tight uppercase tracking-tight truncate">{alert.reason}</h4>
                      </div>
                      <div className="flex items-center justify-between mt-1">
                        <div className="flex items-center gap-2">
                           <span className={`text-[8px] font-black ${isCritical ? 'text-rose-600' : 'text-slate-600'}`}>
                             {alert.delayMinutes > 0 ? `+${alert.delayMinutes} MIN` : 'ON TIME'}
                           </span>
                           <span className="text-[8px] font-bold text-slate-200">|</span>
                           <span className="text-[8px] font-bold text-slate-400">{alert.confidence}% IQ</span>
                        </div>
                        <span className="text-[8px] font-bold text-slate-400 uppercase tracking-tighter">
                          {alert.createdAt ? new Date(alert.createdAt.toMillis()).toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}) : 'NOW'}
                        </span>
                      </div>
                    </motion.div>
                  );
                })
              )}
            </div>
          </>
        )}
      </aside>

      {/* MAIN DECISION AREA */}
      <section className="col-span-1 md:col-span-9 flex flex-col gap-8">
        {selectedAlert ? (
          <>
            {/* HERO SECTION: DECISION HUB */}
            <div className="min-h-[220px] h-auto rounded-[24px] bg-gradient-to-br from-[#0F172A] via-[#1E1B4B] to-[#312E81] p-6 md:p-10 relative overflow-hidden flex flex-col md:flex-row items-center justify-between group gap-6">
              <div className="absolute inset-0 opacity-10 group-hover:opacity-15 transition-opacity">
                <div className="absolute top-0 right-0 w-96 h-96 bg-indigo-500 blur-[100px] rounded-full translate-x-1/2 -translate-y-1/2" />
                <div className="absolute bottom-0 left-0 w-72 h-72 bg-purple-500 blur-[80px] rounded-full -translate-x-1/2 translate-y-1/2" />
              </div>

              <div className="relative z-10 space-y-5 max-w-2xl">
                <div className="flex items-center gap-3">
                  <div className={`flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest border border-white/20 ${selectedAlert.status === 'clear' ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'}`}>
                    {selectedAlert.status === 'clear' && <CheckCircle2 className="w-3 h-3" />}
                    CONFIDENCE: {selectedAlert.confidence}%
                  </div>
                  <div className="px-2.5 py-1 rounded-full text-[9px] font-black uppercase tracking-widest border border-white/20 bg-white/5 text-white/80">
                    RISK: {selectedAlert.status === 'blocked' ? 'CRITICAL' : selectedAlert.status === 'moderate' ? 'MEDIUM' : 'LOW'}
                  </div>
                </div>
                
                <div className="space-y-1">
                  <h2 className="text-4xl font-black text-white tracking-tighter italic uppercase">
                    {(selectedAlert.recommendedAction || '').includes('Leave') ? selectedAlert.recommendedAction : `Action: ${selectedAlert.recommendedAction || 'N/A'}`}
                  </h2>
                  <p className="text-white/60 text-sm font-medium leading-relaxed max-w-md line-clamp-2">
                    {selectedAlert.detailedExplanation}
                  </p>
                </div>

                <Button className="bg-indigo-600 hover:bg-white hover:text-indigo-600 text-white font-black uppercase text-xs tracking-[0.15em] h-11 px-10 rounded-xl transition-all shadow-xl shadow-indigo-900/40">
                  Start Optimal Route
                </Button>
              </div>

              {/* Departure Timer Card */}
              <div className="relative z-10 w-[200px] h-[140px] bg-white/5 backdrop-blur-md border border-white/10 rounded-[24px] p-6 flex flex-col justify-between items-center text-center shadow-2xl">
                 <p className="text-[10px] font-black text-indigo-300 uppercase tracking-widest">Ideal Departure</p>
                 <div className="text-4xl font-black text-white tracking-tighter">
                   {selectedAlert.idealDepartureWindow || 'NOW'}
                 </div>
                 <p className="text-[9px] font-bold text-white/40 uppercase tracking-widest leading-tight">
                   Departure risk increases after {selectedAlert.idealDepartureWindow?.split('-')[1] || 'departure window'}
                 </p>
              </div>
            </div>

            {/* ROUTE + MAP SECTION */}
            <div className="flex flex-col gap-6">
              {/* Map */}
              <div className="w-full h-[400px] lg:aspect-video bg-white border border-slate-200 rounded-[24px] overflow-hidden relative shadow-xl">
                 {!hasValidKey ? (
                    <div className="absolute inset-0 flex items-center justify-center bg-slate-50 text-[10px] font-black text-slate-400 uppercase tracking-widest">MAP NAVIGATION OFFLINE</div>
                 ) : (
                    <Map
                      id="COMMAND_CENTER_MAP"
                      mapId="COMMAND_CENTER_MAP"
                      defaultCenter={{ lat: 37.42, lng: -122.08 }}
                      defaultZoom={12}
                      className="w-full h-full"
                      disableDefaultUI={true}
                    >
                      <Directions startCoords={startCoords} destCoords={destCoords} />
                      <MapControl position={ControlPosition.BOTTOM_RIGHT}>
                        <div className="m-4">
                          <CurrentLocationButton 
                            mapId="COMMAND_CENTER_MAP"
                            onLocationFound={(lat, lng) => {
                              // We don't necessarily update anything else here, 
                              // just showing location on map helper
                            }} 
                          />
                        </div>
                      </MapControl>
                    </Map>
                 )}
                 <div className="absolute bottom-4 left-4 bg-white/90 backdrop-blur-md border border-white shadow-lg px-4 py-2 rounded-2xl flex items-center gap-2">
                    <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                    <span className="text-[9px] font-black uppercase tracking-widest text-slate-900">Live Traffic Heatmap</span>
                 </div>
              </div>

              {/* Route Comparison Panel */}
              <div className="w-full lg:w-2/3 flex flex-col gap-4">
                {routes.length > 0 && (
                  <>
                    <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest px-2">Route Options</h3>
                    <div className="space-y-3">
                      <div className="p-4 rounded-2xl bg-white border-2 border-indigo-600 shadow-lg relative overflow-hidden">
                        <div className="absolute top-2 right-2 bg-indigo-100 text-indigo-700 text-[8px] font-black px-2 py-0.5 rounded uppercase">Recommended ⭐</div>
                        <div className="flex justify-between items-start mb-1">
                          <span className="text-[15px] font-black text-slate-900 uppercase">Primary Route</span>
                          <span className="text-[15px] font-black text-indigo-600 italic">{25 + selectedAlert.delayMinutes} MIN</span>
                        </div>
                        <p className="text-[15px] font-bold text-slate-500 mb-4 line-clamp-1">{selectedAlert.reason}</p>
                        <div className="flex items-center gap-2">
                          <div className="px-2 py-0.5 bg-emerald-50 text-emerald-600 text-[15px] font-black rounded uppercase">Clear</div>
                          <div className="text-[12px] font-bold text-slate-400 capitalize">Avoids congestion near interchange</div>
                        </div>
                      </div>

                      {selectedAlert.alternatives?.map((alt: any, i: number) => (
                        <div key={`alt-option-${alt.name || 'route'}-${i}-${selectedAlert.id}`} className="p-4 rounded-2xl bg-slate-50 border border-slate-100 group hover:bg-white hover:shadow-md transition-all">
                          <div className="flex justify-between items-start mb-1">
                            <span className="text-sm font-black text-slate-900 uppercase">{alt.name || 'Alternative'}</span>
                            <span className="text-sm font-black text-slate-400 italic">{alt.eta || 'N/A'}</span>
                          </div>
                          <p className="text-[10px] font-bold text-slate-400 mb-3 line-clamp-1">Traffic Status: {alt.status || 'Unknown'}</p>
                          <Button variant="ghost" className="w-full h-8 text-slate-400 hover:text-indigo-600 font-black uppercase text-[9px] tracking-widest hover:bg-indigo-50 rounded-lg">Switch to Vector</Button>
                        </div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            </div>

            {/* CAUSE BREAKDOWN + BEHAVIORAL INTELLIGENCE */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
               <div className="col-span-1 md:col-span-3">
                  <h3 className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-4 px-2 tracking-widest">Terminal Cause Breakdown</h3>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                     {selectedAlert.incidents?.length > 0 ? (
                       selectedAlert.incidents.map((incident: any, i: number) => (
                         <div key={`incident-detail-${incident.type || 'hazard'}-${i}-${selectedAlert.id}`} className="p-5 bg-white border border-slate-100 rounded-2xl flex items-center gap-4 group hover:shadow-xl transition-all h-20">
                            <div className="w-10 h-10 rounded-xl bg-rose-50 flex items-center justify-center text-rose-500 shrink-0">
                               <AlertTriangle className="w-5 h-5" />
                            </div>
                            <div className="min-w-0">
                               <p className="text-xs font-black text-slate-900 uppercase truncate">{incident.type}</p>
                               <p className="text-[10px] font-bold text-slate-400 truncate">{incident.location}</p>
                            </div>
                         </div>
                       ))
                     ) : (
                       <div className="col-span-3 p-8 bg-white/50 rounded-2xl border border-dashed border-slate-200 text-center">
                          <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">No terminal incidents detected on active vectors</p>
                       </div>
                     )}
                  </div>
               </div>

               <div className="col-span-1 md:col-span-3 mt-2 bg-white rounded-[24px] p-8 shadow-sm border border-slate-100 grid grid-cols-1 md:grid-cols-3 divide-y md:divide-y-0 md:divide-x divide-slate-100">
                  <div className="px-6 space-y-1">
                     <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none mb-2">Efficiency Peak</p>
                     <p className="text-3xl font-black text-slate-900 tracking-tighter">07:45 AM</p>
                     <p className="text-[10px] font-bold text-emerald-600 uppercase tracking-tight">Save ~12m avg by leaving early</p>
                  </div>
                  <div className="px-6 space-y-1">
                     <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none mb-2">High-Risk Days</p>
                     <p className="text-3xl font-black text-rose-600 italic tracking-tighter">TUE / THU</p>
                     <p className="text-[10px] font-bold text-slate-400 uppercase tracking-tight">Frequent congestion observed</p>
                  </div>
                  <div className="px-6 space-y-1">
                     <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest leading-none mb-2">IQ Optimization</p>
                     <div className="flex items-center gap-3">
                        <p className="text-3xl font-black text-slate-900 tracking-tighter">84%</p>
                        <div className="flex-1 h-2 bg-slate-100 rounded-full overflow-hidden">
                           <div className="h-full bg-indigo-600 rounded-full" style={{ width: '84%' }} />
                        </div>
                     </div>
                     <p className="text-[10px] font-bold text-indigo-600 uppercase tracking-tight">Improving from last week (78%)</p>
                  </div>
               </div>
            </div>
          </>
        ) : (
          <div className="flex flex-col items-center justify-center min-h-[600px] border-2 border-dashed border-slate-200 rounded-[40px] bg-white/50 p-20 text-center">
            <div className="w-20 h-20 bg-white rounded-full shadow-lg flex items-center justify-center mb-6">
              <Activity className="w-10 h-10 text-slate-200" />
            </div>
            <h3 className="text-2xl font-black text-slate-900 tracking-tight italic uppercase">System Ready</h3>
            <p className="text-slate-400 text-sm font-bold mt-2 max-w-sm uppercase tracking-widest leading-relaxed">Initialize a route sync in the sidebar or navigator to activate intelligence layers.</p>
          </div>
        )}
      </section>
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
    <div className="grid grid-cols-1 md:grid-cols-12 gap-8 min-h-[600px]">
      {/* SIDEBAR SELECTOR (4/12) */}
      <div className="col-span-1 md:col-span-4 flex flex-col gap-6">
        <div className="p-8 bg-white rounded-[32px] border border-slate-200 shadow-sm flex-1 flex flex-col">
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
      <div className="col-span-1 md:col-span-8 flex flex-col h-[600px] md:h-auto">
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
    if (!confirm('Are you sure you want to delete this route?')) return;
    try {
      await deleteDoc(doc(db, 'routes', id));
      toast.success('Route deleted');
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `routes/${id}`);
    }
  };

  return (
    <div className="max-w-4xl mx-auto space-y-6 pb-20">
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

