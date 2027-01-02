# From detections to Observations and Tracks

An operator should be able to send an Asset over a ridge to find a white truck, lose contact with the Asset and learn what it saw when it returns. The Asset should be able to recognize the truck and follow its movement while disconnected.

**Share the Track identity. Let each system maintain its own estimate.** Core owns the picture operators share. An Asset can update its estimate immediately from its own sensors, even when connected. Following a vehicle in view should never require a round trip through Core.

**Make fusion decisions reversible.** Preserve what each source reported, what fusion concluded and what people and Assets did. Later evidence can change which vehicle Atlas thinks it saw. An operator [reviewing the Run](#reviewing-a-corrected-run) should be able to understand both the correction and the original decision.

Start with [Scout behind the ridge](#the-truck-behind-the-ridge). Follow [a camera sighting](#one-camera-sighting) through [Track creation](#when-a-track-begins), [prediction](#where-the-vehicle-could-be-now) and [gaps in sightings](#when-a-track-goes-quiet). Use the [replay experiments](#next-step-for-fusion-experiments) to challenge the design.

## Where Atlas fits

Atlas can serve a larger system. It collects evidence, maintains the current operational picture and carries out assigned work. **Execute the operator's intent within the Task's limits.** An operator or an [authorized Plugin](plugins.md#what-a-plugin-can-do) can request work. The Asset chooses how to achieve the objective within those limits.

**Where could the truck be now?** Atlas uses recent motion and [observed time at rest](#how-long-was-it-stationary) to estimate where to look.

**Does the same truck arrive every morning at eight?** Leave that question to an external system. It can collect [Observations and thread history](../../packages/atlas-client/README.md#follow-one-observation-thread) during a Run and retain the data it needs. External systems own bulk analysis, long-term pattern-of-life analysis and higher-level mission planning. Atlas's [closed Runs](core.md#between-runs) remain local archives.

## What exists today

Atlas supports [Observations](../../protocol/README.md#observation), [thread history](../README.md#follow-observation-threads), [terrain-aware regions](core.md#observation-region) and [delivery after a disconnect](../../gateway/docs/fieldlinks.md#when-a-rover-goes-out-of-range). The [Interface grouping](../../interface/src/tracks.ts) is a stand-in. The [Track record](../../protocol/README.md#tracks) is provisional.

The rest of this document describes the proposed design and how to test it. The [current Commands](../../protocol/README.md#commands) cover movement, takeoff, return home and landing. The Observation SDK, fusion engine and Tasks to find or follow a Track still need to be built. The [Fieldlink](../../gateway/docs/fieldlinks.md#fieldlink-sdk) does not automatically send Assets the shared picture.

## The truck behind the ridge

1. **Last sighting.** A camera sees a white truck heading along a road into terrain that hides it. Keep the last few sightings visible with their times. Show where the truck could be now separately from where it was seen.
2. **No sighting at the exit.** The truck should have reached the far side by now. If a working sensor [watched the exit](#what-a-missing-sighting-means) throughout that interval and reported no vehicle, staying behind the ridge becomes more plausible. If the exit was unwatched, silence tells us little.
3. **Send Scout to look and return.** Before losing contact, Scout receives the shared Track ID, the description “white truck,” the last sightings and an estimate of position, motion and uncertainty with its timestamp. Scout has the road and terrain context it needs for offline use. The ID alone would leave Scout with nothing to search from.
4. **Search offline.** Scout predicts where the truck could have gone. Its camera produces new Observations. Scout compares them with the description and plausible movement. When the evidence supports a match, Scout updates its local estimate under the same Track ID. Operators see Core's estimate until Scout can report back.
5. **Return and reconnect.** The Fieldlink forwards the buffered Observations with their original measurement times. Core evaluates them alongside sightings from other sources. The operator can see which truck Scout observed, when it saw it and whether Core associated those sightings with the assigned Track.

**Core alone decides which Observations belong to a shared Track.** Scout can use a match locally while disconnected. Core can reject that match or recognize a connection Scout missed. A local mistake must leave the original Observations available for either decision. Keep Scout's interpretation separate from those reports. Sending its starting estimate back as a new sighting would count Core's evidence twice.

## Who decides what

| Owner | Decision |
| --- | --- |
| Sensor integration on the Asset | What did the camera, radar or other sensor detect? Does its own tracker recognize it from an earlier measurement? |
| Observation SDK on the Asset | What did the source measure, when and with what uncertainty? Which local thread carries the sighting? |
| Local fusion on a capable Asset | Which sightings fit the assigned Track? Where could the object be now, given the evidence available here? |
| Asset software | How should the Asset carry out the assigned work using its local estimate? |
| Fieldlink and Gateway | How do the assignment and reports reach their destinations as contact changes? |
| Core fusion | Which sightings belong together across the Run? What estimate and history should all operators see? |
| Interface | Which Tracks does this operator want to see or receive notifications about? |

Keep calibration and timing close to the hardware. Sending raw boxes to Core would make Core responsible for every camera's lens, mounting and movement history. Core sees evidence from across the Run, so it owns the estimate shared by all operators.

Provide two independently usable libraries. The optional Observation SDK converts detections into standard measurements. Devices that already produce trustworthy Observations can send them directly. The same replaceable fusion engine can run in Core and on Assets that need local estimates. A reporting sensor needs neither a background service nor a copy of the whole Run.

Start with explicit, repeatable rules for matching sightings, estimating motion and maintaining identity. Recorded inputs should let a reviewer explain a decision and reproduce it. Consider learned models where they improve on that baseline in replay.

### When a correction changes the work

**Keep the assignment separate from the match.** Suppose Scout's assignment is to follow Track 42. On reconnect, Core establishes that Scout followed a different truck while offline. Correcting the match leaves the original Task intact. Reevaluate how to carry it out within the assigned objective and limits. Scout can act automatically when the Task allows it. The operator can intervene without having to approve each correction.

Record consequential decisions in the Run log and show them in [Activity](core.md#activity-feed). Include the time, actor, affected Task and Track, supporting evidence and resulting action. Keep Core's decision about identity distinct from Scout's report of what it actually did. An example entry might read like this.

> **14:32:08 · Scout changed course during Task T7, Follow Track 42.** A second camera kept the original truck in view while Scout was offline. Core determined that Scout had found a different truck. Scout reported that it resumed following the original truck.

This freedom depends on the Asset's capabilities. A stationary camera can keep observing. A capable aircraft or vessel can adapt its route within the Task's limits. A shared fusion engine should also work on a ground sensor that never moves. Complex rerouting and mission planning are outside the initial fusion work.

## One camera sighting

The integration captures frames and runs the detector. It supplies the SDK with calibration, mounting geometry and timestamped readings of Asset position, orientation and camera movement. This sketch shows the intended developer experience. The API is still open.

```ts
const camera = observations.camera({ calibration, mounting, maxRange: 300 })

camera.detect({
  capturedAt: frame.timestamp,
  localId: 42,
  kind: "vehicle",
  confidence: 0.89,
  box: { x: 640, y: 320, width: 120, height: 80 }
})
```

1. **Recover the sensor's position and orientation at capture.** Use the frame time for `observedAt`. If the camera turns 10° while detection runs, using its later orientation can miss a vehicle 100 m away by about 17 m. Both bearings can pass schema validation.
2. **Convert pixels to a direction.** Use the calibrated lens and camera orientation to express bearing clockwise from true north and elevation relative to the horizon. Account for uncertainty in the detection, timing and orientation.
3. **Report what the measurement supports.** Send a `bearing` with the sensor origin, angular margins and maximum range. Include elevation together with its margin when known. The 300 m limit says how far the camera can see. It gives no distance to this vehicle. Core can narrow the visible ground using terrain.

A radar that already measures bearing and distance can supply `bearing-range` directly. A geographic point or velocity needs its own supporting measurement or estimate. Omit unknown quantities. Detection confidence says how sure the detector was of the sighting. It says nothing about position accuracy or whether another sensor saw the same vehicle.

### Following the vehicle between frames

The SDK maps the camera's local object ID to an Atlas thread for this Run. Call [`link.nextThread()`](../../gateway/docs/fieldlinks.md#sightings-and-files) once and reuse the number while the camera follows the vehicle. Start a new thread when continuity is lost. A one-off detection gets its own thread. If a detector supplies only boxes, add optional local tracking when an integration needs it.

Separate local updates from reporting rate. A camera can process 30 frames per second and update local fusion from each fresh measurement. The Asset can send the first sighting, meaningful changes and periodic fresh measurements at a lower rate.

## When a Track begins

One Observation can start a Track when it describes a new object. A later sighting can update that Track. The strength of the evidence determines what Atlas can say about the object.

| First Observation | What the first estimate can support |
| --- | --- |
| ADS-B report with position and velocity | A located aircraft with reported motion |
| Drone camera with a known viewing angle and terrain | A region of visible ground where the vehicle could be |
| Radar bearing and range | A position bounded by both measurement errors |
| Single radio or acoustic bearing | A direction and possible region, with distance still unknown |

A Track can exist without a precise point. The source's thread connects its own sightings. The Track ID lets systems refer to the same object across sources and across breaks in local contact. Scout can start a fresh camera thread after losing sight of the truck and still associate the new sightings with the original Track.

### When Atlas knows something is there but cannot identify it

A camera reports a vehicle, a thermal sensor reports an animal and radar confirms movement. Their measurements agree on position and motion. If the evidence supports one object but cannot settle its kind, show one Track with **unknown** classification. Let the operator inspect the conflicting reports and distinguish disagreement from a lack of classification evidence.

Judge existence, position accuracy, identity and classification separately. A source's [detection confidence](../../protocol/README.md#observation) cannot settle all four questions. Keep the reported kinds intact when Core revises the Track's classification.

## Where the vehicle could be now

Keep the observed trail, the estimate for the present and forecasts for later times distinguishable. A vehicle last seen moving at 15 m/s could be 150 m farther along after ten seconds at that speed. The last sighting stays where it was. Show the estimate's time and widen its uncertainty as the gap grows.

Roads can make some paths more likely. At a junction the truck could turn, stop or leave the road. Keep those possibilities open when evidence is weak. A sighting in a field can outweigh the road prediction. The same principle applies to waterways for vessels and rail lines for trains.

### How long was it stationary?

Track the duration of observed stillness separately from the time since the last sighting. Five minutes of sightings followed by six hours of silence support five minutes of observed stillness. During the gap the vehicle could have moved.

After ten minutes without a sighting, a truck observed parked for six hours is more likely to remain near its last position than a car last seen moving at highway speed. A brief stop at a junction gives less reason to expect the vehicle to stay there. Show the age of the evidence in each case.

### What a missing sighting means

A camera watches a parked truck from 8 AM to 10 AM. A van then blocks the view until noon. What fusion can infer depends on what the sensor could detect during that time.

| What happened | What the evidence supports |
| --- | --- |
| The van blocks the space or the camera turns away | The camera lost sight of the truck. Preserve its last sighting and let uncertainty grow. |
| The camera disconnects | Core lacks fresh reports. The Asset may still be observing locally. |
| The camera has a clear view and confirms the space is empty | The truck likely left that space. Its route and departure time may still be unknown. |
| The view clears and a matching truck is there | Reassess the match using the earlier Track. The truck could have left and returned during the gap. |

Fusion needs evidence that the sensor was operating, covered the relevant place and time, and could reasonably have detected the object. Today's [camera Report](../../protocol/README.md#reports) gives orientation and field of view. It cannot show that a van blocked the space or confirm that the space was empty. How to report that evidence remains open.

## When a Track goes quiet

Core weighs elapsed time, location uncertainty, object kind, motion history and sensor coverage. A person entering a forest and a truck parked for hours can disappear from view at the same instant. The truck's last position may remain useful long after the person's possible location has spread across the forest.

| Proposed state | What operators can infer |
| --- | --- |
| Active | Recent Observations support the estimate. |
| Predicted | Fresh sightings have stopped. The estimate still narrows where to look. |
| Lost | The last sighting is known, but the current location is too uncertain to guide a search. |
| Archived | The Track remains available for historical review outside the live picture. |

The Interface lets each operator choose which states to display and how long to show older Tracks. Marking a Track as important adds a personal notification, for example when it is rediscovered. The preference stays in the Interface. It changes no Core state, fusion decision, Task or Asset behavior.

### A similar vehicle appears fifteen minutes later

Track 42 disappeared behind a building. A vehicle of the same color and shape appears nearby. If continuity is clear, resume Track 42. If the resemblance is all Atlas has, start a new Track and leave 42 lost. An Asset assigned to 42 keeps that assignment.

Later evidence may establish that both Tracks describe the same vehicle. Core can then reconcile their histories, record the correction and [reevaluate affected work](#when-a-correction-changes-the-work). Preserve the earlier IDs and decisions for review. Start without a network of possible matches. Add that complexity only if replay shows a benefit.

## Do three Observations describe one vehicle?

Imagine a junction 120 m east of camera A7 and 100 m north of radar A9. Both sensors are stationary. The camera can measure direction only.

| Measurement time | Thread | Evidence |
| --- | --- | --- |
| 14:00:00 | A7.12 | A camera sees a vehicle due east, 90° ±5°, within 300 m. |
| 14:00:04 | A7.12 | The camera still sees the vehicle at 90° ±5°. |
| 14:00:04 | A9.12 | The radar sees a vehicle due north, 0° ±2°, at 100 ±3 m. That places it near the junction, inside the camera's wedge. |

The camera links its two sightings. The two sources chose thread number 12 independently. Core still has to decide whether the radar saw the same vehicle.

Each instance of the fusion engine has three jobs.

1. **Associate sightings.** Compare each measurement with where each candidate could have been at that measurement time. Use the original geometry, margins and motion evidence. If two vehicles fit the radar reading, leave the match unresolved.
2. **Estimate position and motion.** If the evidence supports one vehicle, use both sensors' measurements to constrain its position. These three sightings alone leave its speed unknown. Repeated frames share mounting errors, so counting each frame as independent evidence can overstate accuracy.
3. **Maintain identity.** Decide when to start, continue or retire a Track. When uncertain, prefer showing a possible duplicate over merging two real vehicles and hiding one.

Core records its decisions in the Run log and shares its estimate in the picture. Reference each contributing Observation by source, thread and observed time. Keep the source reports intact. The [Fieldlink can deliver the latest sighting first](../../gateway/sdk/replay.ts), so use measurement time to place each sighting in the history. An earlier sighting arriving last can change the interpretation of the journey without becoming the newest sighting.

Eventually operators should be able to correct a classification, associate sightings, or split or merge Tracks. Record human decisions separately so a later reviewer can distinguish what the sensor reported, what fusion inferred and what the operator changed. Defer those controls until automatic fusion can be evaluated.

## Reviewing a corrected Run

At 10:00 Core combines sightings of two vehicles at an intersection into one Track. An operator assigns an Asset to follow it. At 10:15 Scout reconnects with Observations from 10:00 that establish there were two vehicles. At 10:30 the operator rewinds to 10:00.

| History view | What the operator sees at 10:00 |
| --- | --- |
| **Reconstructed history** (default) | Two vehicles, using the best reconstruction available now, including Scout's late evidence. |
| **As known at the time** | One Track, using the evidence and decisions available to Core by 10:00. This explains what informed an assignment made then. |

Keep the selected time fixed when switching views. Preserve measurement time, when Core received each report and when it made each decision in the [Run log](core.md#run-log). Record corrections as later decisions. Both views retain the actual Task requests and actions. Reconstructing a journey never reissues work.

## Next step for fusion experiments

Build a replay harness before adding more rules for ambiguous matches. Simulate known paths, generate imperfect Observations and control what each system receives and when. Keep the actual paths hidden from fusion until scoring. Compare replaceable fusion implementations on identical inputs.

Start with one moving camera and one vehicle. Repeat with a real vehicle following an independently measured path. Record detections, calibration, sensor movement and timestamps. Replay the same inputs through simulated and physical Asset software. Check how often the true direction falls inside the reported margins as the camera turns.

Then replay the resulting Observations with radar in Core. Compare against the best single sensor. Measure position and prediction error, false merges, splits, identity switches, reporting delay and time to recover after a mistake. Check that replay after restart reproduces the decisions. Use the simplest approach that performs well on these cases.

### What to check

**Replay the intersection.** Withhold Scout's reports until 10:15. Rewind to 10:00. Check for two vehicles in reconstructed history and one Track as known at the time. Both views must preserve the original assignment. The correction belongs at 10:15.

**Replay the rediscovery.** Run the same fifteen-minute gap twice, once with the original vehicle returning and once with a similar vehicle arriving. Check that resemblance alone never transfers an assignment. Supply decisive evidence later and measure how quickly Core recovers the correct identities.

**Disagree on classification.** Keep the measurements consistent while the sensors disagree about the object's kind. Check that Core can maintain one Track with an unknown kind and that operators can still inspect each source's classification.

**Test two vehicles at the junction.** In a separate synthetic check, two simultaneous camera point estimates placed vehicles 2 m east and 2 m west of the junction, each with ±1 m margins. The Interface stand-in grouped them into one Track halfway between them, outside both margins. Adding the radar reading above produced the same grouping. Both vehicles fit that reading. Core should preserve both vehicles and leave the radar sighting unassigned until more evidence distinguishes them.

**Replay the ridge crossing.** Disconnect Scout after it receives the Track. Check that new sightings update its estimate before it reconnects. Give Core a newer sighting from another source. Restore contact and deliver Scout's latest report first, then fill in the gaps. Both histories should explain what each system knew at the time. Core should count each sighting once and keep the newer evidence visible.

**Replay the parking lot.** Hold the last sighting and elapsed time constant. Compare an obstructed view, a disconnected camera and a confirmed empty space. Only the clear, empty view supplies evidence of departure. Repeat with a brief stop and six hours of observed stillness. Check that the estimate changes with the motion history and that the gap adds no observed time.

### Replay the same journey with different evidence

Give Scout only the evidence available before it lost contact and its own sightings of two white trucks. Give Core the other camera's reports, then Scout's buffered Observations on return.

| What Scout did offline | What Core learns from the other camera | What to check |
| --- | --- | --- |
| Followed a different white truck under the assigned ID | The camera continuously followed the original truck elsewhere at the same time | The original ID stays with the continuously observed truck. Activity explains Core's correction and Scout's response. |
| Started a new thread and missed the match | The camera followed the original truck into Scout's view | Core can connect Scout's sightings to the original Track despite the break in local continuity. |
| Matched one of two similar trucks | Simultaneous sightings establish two vehicles, but both paths fit the last known sighting of the original truck | Keep both vehicles visible. Review how the operator should see the unresolved identity. |

Count missed matches and incorrect matches separately. A false merge can hide a vehicle, so give it greater weight than a duplicate. Check the local decision against what Scout could know at the time and the shared decision against all evidence available to Core.

### Scenarios for the next review

Ask what the operator should see and what the Asset should do in one concrete situation at a time. Use the answer to check the assumptions behind the design.

- **A disputed match.** Core can establish that two trucks exist but cannot tell which one carried the original identity. How should the operator see the last undisputed history and the two possible continuations?
- **An empty road.** A camera watches the exit for ten minutes. How does it tell Core which parts of the road it could actually see and what it could detect there? At what uncertainty does the prediction stop helping the operator?
- **A correction outside Task limits.** Core locates the original truck outside Scout's permitted area. What should Scout do within the existing assignment, and what should Activity show?
- **A description travels offline.** Today a source can put “white truck” in a note. What does Scout need to receive to use that description, and how should it weigh a partial match?
- **A moving camera.** A camera reports ±5° while its own position and timing are uncertain. How often should the true direction fall inside that margin? Protocol defines units but no probability or separate origin error.
- **A second device.** A native integration passes the same recordings without the SDK. Which parts of the library still earn their cost, and where would shared tests suffice?
